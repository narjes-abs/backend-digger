"""Background duplicates jobs: the manager (fake executor) and the real routes (accept, poll, one at a time, failures)."""
import threading
import time

import pytest

from api.routers import ingest_live
from core.ingest.dedupe_jobs import (
    KEEP_FINISHED,
    ChunksItem,
    DedupeJobs,
    ItemFailed,
    ItemOutcome,
    JobBusy,
    RemoveDocumentItem,
)
from core.ingest.loaders._common import make_doc_id
from core.ingest.pipeline import _doc_lock
from tests.test_ingest_live import MD, TXT, client, events_of, upload  # noqa: F401

COPY = "# Guide\n" + "The guide explains how orders are created and paid. " * 40


def wait_finished(get, timeout=5.0):
    """Poll `get()` (a job dict) until the job is finished."""
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        job = get()
        if job["state"] in ("done", "done_with_failures"):
            return job
        time.sleep(0.01)
    raise AssertionError(f"job did not finish: {job}")


def remove_item(doc_id="d1", label="Remove d1"):
    return RemoveDocumentItem(kind="remove_document", doc_id=doc_id, label=label)


def chunk_item(n_pairs, label="Chunks", expected=1):
    pairs = [{"keep_id": f"k:{i}", "drop_id": f"d:{i}"} for i in range(n_pairs)]
    return ChunksItem(kind="chunks", action="remove", pairs=pairs, expected_removed=expected, label=label)


# ---- the manager, with a fake executor ----

def test_manager_counts_progress_and_collects_removed_ids():
    gate, started = threading.Event(), threading.Event()
    seen = []

    def execute(item):
        seen.append(item.label)
        if item.label == "second":
            started.set()
            assert gate.wait(5)
        if isinstance(item, ChunksItem):
            return ItemOutcome(removed_chunk_ids=[p.drop_id for p in item.pairs][:1])
        return ItemOutcome(removed_doc_ids=[item.doc_id])

    jobs = DedupeJobs()
    first = jobs.submit([remove_item("a", "first"), remove_item("b", "second"), chunk_item(3, "third")], execute)
    assert first["state"] in ("queued", "running") and first["total"] == 5 and first["left"] in (5, 4)
    assert len(first["id"]) == 12

    assert started.wait(5)
    mid = jobs.get(first["id"])  # polled while the second item is held
    assert (mid["state"], mid["done"], mid["failed"], mid["left"]) == ("running", 1, 0, 4)
    assert mid["removed_doc_ids"] == ["a"] and mid["finished_at"] is None
    assert jobs.active()["id"] == first["id"]

    gate.set()
    done = wait_finished(lambda: jobs.get(first["id"]))
    assert seen == ["first", "second", "third"]  # in the given order
    assert (done["state"], done["done"], done["failed"], done["left"]) == ("done", 5, 0, 0)
    assert done["removed_doc_ids"] == ["a", "b"] and done["removed_chunk_ids"] == ["d:0"]
    assert done["finished_at"] and jobs.active() is None


def test_a_failing_item_is_recorded_and_the_rest_still_run():
    def execute(item):
        if item.label == "bad doc":
            raise ItemFailed("Document not found")
        if item.label == "bad chunks":
            raise RuntimeError("disk exploded")
        return ItemOutcome(removed_doc_ids=[getattr(item, "doc_id", "x")])

    jobs = DedupeJobs()
    job = jobs.submit([remove_item("a", "bad doc"), chunk_item(4, "bad chunks"), remove_item("c", "good")], execute)
    done = wait_finished(lambda: jobs.get(job["id"]))
    assert (done["state"], done["done"], done["failed"], done["left"], done["total"]) == ("done_with_failures", 1, 5, 0, 6)
    first, second = done["failures"]
    assert (first["label"], first["message"], first["count"]) == ("bad doc", "Document not found", 1)
    assert (second["label"], second["count"]) == ("bad chunks", 4)
    assert "RuntimeError" in second["message"] and "disk exploded" not in second["message"]
    assert done["removed_doc_ids"] == ["c"]


def test_second_job_is_refused_while_one_is_active_then_accepted():
    gate = threading.Event()
    jobs = DedupeJobs()
    first = jobs.submit([remove_item()], lambda item: (gate.wait(5), ItemOutcome())[1])
    with pytest.raises(JobBusy) as busy:
        jobs.submit([remove_item()], lambda item: ItemOutcome())
    assert busy.value.job_id == first["id"] and first["id"] in str(busy.value)
    gate.set()
    wait_finished(lambda: jobs.get(first["id"]))
    second = jobs.submit([remove_item()], lambda item: ItemOutcome())
    assert second["id"] != first["id"]
    wait_finished(lambda: jobs.get(second["id"]))


def test_only_the_last_finished_jobs_are_kept():
    jobs = DedupeJobs()
    ids = []
    for _ in range(KEEP_FINISHED + 2):
        job_id = jobs.submit([remove_item()], lambda item: ItemOutcome())["id"]
        wait_finished(lambda i=job_id: jobs.get(i))
        ids.append(job_id)
    assert [jobs.get(i) is not None for i in ids] == [False, False] + [True] * KEEP_FINISHED
    assert jobs.get("nope") is None


# ---- through the real routes ----

def docs_of(client):
    return {d["name"]: d for d in client.get("/ingest/documents").json()}


def chunk_ids_by_doc(client):
    vector = client.app.state.stores.vector
    by_doc = {}
    for i in sorted(vector.snapshot(with_vectors=False, with_documents=False)["ids"], key=lambda i: (i.rsplit(":", 1)[0], int(i.rsplit(":", 1)[1]))):
        by_doc.setdefault(i.rsplit(":", 1)[0], []).append(i)
    return by_doc


def poll(client, job_id):
    return wait_finished(lambda: client.get(f"/ingest/dedupe-jobs/{job_id}").json())


def test_idle_and_unknown_job(client):
    r = client.get("/ingest/dedupe-jobs/active")
    assert r.status_code == 200 and r.json() is None
    r = client.get("/ingest/dedupe-jobs/abcdef123456")
    assert r.status_code == 404 and r.json() == {"detail": "Job not found"}


def test_remove_documents_job_is_accepted_progresses_and_stays_readable(client):
    events_of(client, upload(client, [("orders.md", MD), ("orders_copy.md", MD), ("pay.txt", TXT)]))
    docs = docs_of(client)
    chunks_before = client.app.state.stores.vector.count()
    items = [{"kind": "remove_document", "doc_id": docs[n]["id"], "label": n} for n in ("orders_copy.md", "pay.txt")]

    r = client.post("/ingest/dedupe-jobs", json={"items": items})
    assert r.status_code == 202
    job = r.json()
    assert set(job) == {"id", "state", "total", "done", "failed", "left", "failures", "removed_doc_ids",
                        "removed_chunk_ids", "created_at", "finished_at"}
    assert job["total"] == 2 and job["state"] in ("queued", "running", "done")

    done = poll(client, job["id"])
    assert (done["state"], done["done"], done["failed"], done["left"]) == ("done", 2, 0, 0)
    assert done["removed_doc_ids"] == [docs["orders_copy.md"]["id"], docs["pay.txt"]["id"]]
    assert set(docs_of(client)) == {"orders.md"}
    assert client.app.state.stores.vector.count() == chunks_before - docs["orders_copy.md"]["chunks"] - docs["pay.txt"]["chunks"]
    assert client.get("/ingest/dedupe-jobs/active").json() is None
    assert client.get(f"/ingest/dedupe-jobs/{job['id']}").json() == done  # still readable after the finish


def test_a_missing_document_fails_alone_and_later_items_still_run(client):
    events_of(client, upload(client, [("orders.md", MD), ("pay.txt", TXT)]))
    docs = docs_of(client)
    items = [{"kind": "remove_document", "doc_id": "gone-doc", "label": "Ghost"},
             {"kind": "remove_document", "doc_id": docs["pay.txt"]["id"], "label": "pay.txt"}]
    done = poll(client, client.post("/ingest/dedupe-jobs", json={"items": items}).json()["id"])
    assert (done["state"], done["done"], done["failed"], done["left"]) == ("done_with_failures", 1, 1, 0)
    assert done["failures"] == [{"label": "Ghost", "message": "Document not found", "count": 1}]
    assert set(docs_of(client)) == {"orders.md"}


def test_merge_job_moves_chunks_and_stale_counts_fail_the_item(client):
    events_of(client, upload(client, [("orders.md", MD), ("orders_copy.md", MD), ("pay.txt", TXT)]))
    docs = docs_of(client)
    keep, dup, other = (docs[n]["id"] for n in ("orders.md", "orders_copy.md", "pay.txt"))
    pre = client.post("/ingest/documents/merge", json={"keep_id": keep, "drop_id": dup}).json()
    good = {"chunks_moved": pre["chunks_moved"], "chunks_dropped": pre["chunks_dropped"]}
    items = [
        {"kind": "merge_documents", "keep_id": keep, "drop_id": other, "label": "stale",
         "expected": {"chunks_moved": 0, "chunks_dropped": 0}},
        {"kind": "merge_documents", "keep_id": keep, "drop_id": dup, "label": "copy", "expected": good},
    ]
    done = poll(client, client.post("/ingest/dedupe-jobs", json={"items": items}).json()["id"])
    assert (done["state"], done["done"], done["failed"]) == ("done_with_failures", 1, 1)
    assert done["removed_doc_ids"] == [dup]
    assert done["failures"][0]["label"] == "stale" and "Preview again" in done["failures"][0]["message"]
    assert set(docs_of(client)) == {"orders.md", "pay.txt"}


def test_chunk_item_progress_skipped_pairs_count_as_done_and_fewer_than_expected_is_fine(client):
    events_of(client, upload(client, [("a.md", COPY), ("b.md", COPY)]))
    by_doc = chunk_ids_by_doc(client)
    (ka, *_), (kb, *_) = by_doc.values()
    vector = client.app.state.stores.vector
    before = vector.count()
    pair = {"keep_id": ka, "drop_id": kb}
    items = [
        {"kind": "chunks", "action": "remove", "pairs": [pair, pair], "expected_removed": 1, "label": "first"},
        {"kind": "chunks", "action": "remove", "pairs": [pair], "expected_removed": 1, "label": "already gone"},
    ]
    done = poll(client, client.post("/ingest/dedupe-jobs", json={"items": items}).json()["id"])
    assert (done["state"], done["total"], done["done"], done["failed"], done["left"]) == ("done", 3, 3, 0, 0)
    assert done["removed_chunk_ids"] == [kb] and vector.count() == before - 1


def test_chunk_item_removing_more_than_confirmed_fails_with_its_pair_count(client):
    events_of(client, upload(client, [("a.md", COPY), ("b.md", COPY)]))
    (ka, *_), (kb, *_) = chunk_ids_by_doc(client).values()
    vector = client.app.state.stores.vector
    before = vector.count()
    items = [{"kind": "chunks", "action": "remove", "pairs": [{"keep_id": ka, "drop_id": kb}] * 2,
              "expected_removed": 0, "label": "too many"}]
    done = poll(client, client.post("/ingest/dedupe-jobs", json={"items": items}).json()["id"])
    assert (done["state"], done["done"], done["failed"]) == ("done_with_failures", 0, 2)
    assert done["failures"][0]["label"] == "too many" and done["failures"][0]["count"] == 2
    assert done["removed_chunk_ids"] == [] and vector.count() == before


def test_polling_stays_instant_while_a_job_waits_on_a_busy_document_and_a_second_job_gets_409(client, monkeypatch):
    monkeypatch.setattr(ingest_live, "LOCK_PAUSE_S", 0.02)
    monkeypatch.setattr(ingest_live, "LOCK_ATTEMPTS", 500)
    events_of(client, upload(client, [("orders.md", MD), ("orders_copy.md", MD)]))
    docs = docs_of(client)
    keep, dup = docs["orders.md"]["id"], docs["orders_copy.md"]["id"]
    pre = client.post("/ingest/documents/merge", json={"keep_id": keep, "drop_id": dup}).json()
    item = {"kind": "merge_documents", "keep_id": keep, "drop_id": dup, "label": "copy",
            "expected": {"chunks_moved": pre["chunks_moved"], "chunks_dropped": pre["chunks_dropped"]}}

    lock = _doc_lock(keep)
    assert lock.acquire(blocking=False)  # the document is being written elsewhere: the job has to wait
    try:
        job = client.post("/ingest/dedupe-jobs", json={"items": [item]}).json()
        time.sleep(0.1)
        started = time.monotonic()
        held = client.get(f"/ingest/dedupe-jobs/{job['id']}").json()
        active = client.get("/ingest/dedupe-jobs/active").json()
        assert time.monotonic() - started < 1.0
        assert held["state"] == "running" and (held["done"], held["left"]) == (0, 1)
        assert active["id"] == job["id"]
        assert len(client.get("/ingest/documents").json()) == 2  # other calls are served meanwhile

        busy = client.post("/ingest/dedupe-jobs", json={"items": [item]})
        assert busy.status_code == 409
        assert busy.json()["detail"] == f"A duplicates job is already running (id {job['id']})."
        assert busy.headers["X-Job-Id"] == job["id"]
    finally:
        lock.release()
    done = poll(client, job["id"])
    assert (done["state"], done["done"]) == ("done", 1)
    assert set(docs_of(client)) == {"orders.md"}


def test_a_document_still_busy_after_all_retries_fails_the_item(client, monkeypatch):
    monkeypatch.setattr(ingest_live, "LOCK_PAUSE_S", 0.001)
    monkeypatch.setattr(ingest_live, "LOCK_ATTEMPTS", 3)
    events_of(client, upload(client, [("orders.md", MD), ("orders_copy.md", MD)]))
    docs = docs_of(client)
    keep, dup = docs["orders.md"]["id"], docs["orders_copy.md"]["id"]
    item = {"kind": "merge_documents", "keep_id": keep, "drop_id": dup, "label": "copy",
            "expected": {"chunks_moved": 0, "chunks_dropped": docs["orders_copy.md"]["chunks"]}}
    lock = _doc_lock(dup)
    assert lock.acquire(blocking=False)
    try:
        done = poll(client, client.post("/ingest/dedupe-jobs", json={"items": [item]}).json()["id"])
    finally:
        lock.release()
    assert done["state"] == "done_with_failures" and "being written" in done["failures"][0]["message"]
    assert set(docs_of(client)) == {"orders.md", "orders_copy.md"}


def test_a_document_being_indexed_fails_its_item(client):
    from core.ingest.live import LiveRun, LiveRuns

    events_of(client, upload(client, [("orders.md", MD), ("pay.txt", TXT)]))
    live = LiveRuns()
    live._add(LiveRun("busy-run", ["pay.txt"]))
    client.app.state.live_runs = live
    item = {"kind": "remove_document", "doc_id": make_doc_id("pay.txt"), "label": "pay.txt"}
    done = poll(client, client.post("/ingest/dedupe-jobs", json={"items": [item]}).json()["id"])
    assert done["state"] == "done_with_failures" and "being indexed" in done["failures"][0]["message"]
    assert len(docs_of(client)) == 2


def test_bad_requests_are_refused_before_a_job_exists(client):
    ok = {"kind": "remove_document", "doc_id": "some-doc", "label": "x"}
    assert client.post("/ingest/dedupe-jobs", json={"items": []}).status_code == 422
    assert client.post("/ingest/dedupe-jobs", json={"items": [{"kind": "shred", "label": "x"}]}).status_code == 422
    assert client.post("/ingest/dedupe-jobs", json={"items": [{**ok, "label": ""}]}).status_code == 422
    assert client.post("/ingest/dedupe-jobs", json={"items": [{**ok, "label": "x" * 201}]}).status_code == 422
    assert client.post("/ingest/dedupe-jobs", json={"items": [{**ok, "doc_id": "..%2Fx"}]}).status_code == 404
    pair = {"keep_id": "a:0", "drop_id": "b:0"}
    chunks = {"kind": "chunks", "action": "remove", "expected_removed": 1, "label": "c"}
    assert client.post("/ingest/dedupe-jobs", json={"items": [{**chunks, "pairs": []}]}).status_code == 422
    assert client.post("/ingest/dedupe-jobs", json={"items": [{**chunks, "pairs": [pair] * 101}]}).status_code == 422
    assert client.post("/ingest/dedupe-jobs", json={"items": [{**chunks, "action": "shred", "pairs": [pair]}]}).status_code == 422
    assert client.post("/ingest/dedupe-jobs", json={"items": [{**chunks, "pairs": [{"keep_id": "..%2Fx:0", "drop_id": "b:0"}]}]}).status_code == 404
    too_many = [{**chunks, "pairs": [pair] * 100, "label": f"c{n}"} for n in range(201)]
    assert client.post("/ingest/dedupe-jobs", json={"items": too_many}).status_code == 422
    assert client.get("/ingest/dedupe-jobs/active").json() is None  # nothing was accepted
