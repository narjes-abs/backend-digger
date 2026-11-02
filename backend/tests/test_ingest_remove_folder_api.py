"""Remove a folder through the API: preview, confirmation, conflicts, job polling, and the refusals during a removal."""
import threading
import time
from types import SimpleNamespace

import pytest

from api import auth
from api.routers import ingest_live
from core.ingest.live import LiveRun
from core.ingest.pipeline import run_ingest
from tests.test_ingest_live import MD, client, events_of  # noqa: F401

PROSE = "The {w} service handles requests for customers and returns a status. " * 12
FILES = {
    "paypal/refunds.md": "# Refunds\n\n" + PROSE.format(w="zebrafish"),
    "paypal/disputes.md": "# Disputes\n\n" + PROSE.format(w="walrus"),
    "stripe/charges.md": "# Charges\n\n" + PROSE.format(w="quokka"),
    "top.md": "# Top\n\n" + PROSE.format(w="ocelot"),
}


def ingest(client, tmp_path, names, run_id="seed", force=False):
    root = tmp_path / "corpus"
    for name in names:
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(FILES[name], encoding="utf-8")
    s = client.app.state
    list(run_ingest([root / n for n in names], root=root, embeddings=s.stores.vector._chroma.embeddings, vector_store=s.stores.vector,
                    record_store=s.records, keyword_store=s.stores.keyword, run_id=run_id, force=force))


@pytest.fixture
def seeded(client, tmp_path):
    ingest(client, tmp_path, list(FILES))
    return client


def preview(client, name="paypal"):
    return client.get("/ingest/folders/removal-preview", params={"name": name})


def remove(client, name="paypal", **over):
    p = preview(client, name).json()
    body = {"name": name, "confirm_name": name, "expected": {"documents": p["documents"], "chunks": p["chunks"]}, **over}
    return client.post("/ingest/folders/remove", json=body)


def wait_job(client, job_id, timeout=15.0):
    end = time.time() + timeout
    while time.time() < end:
        job = client.get(f"/jobs/{job_id}").json()
        if job["status"] != "running":
            return job
        time.sleep(0.02)
    raise AssertionError("the job did not finish in time")


def search_sources(client, query="zebrafish customers status"):
    r = client.post("/retrieval/search", json={"query": query, "modes": ["semantic", "keyword"], "k": 50})
    assert r.status_code == 200, r.text
    return {h["source"] for hits in r.json()["hits"].values() for h in hits}


def doc_names(client):
    return {d["name"] for d in client.get("/ingest/documents").json()}


@pytest.fixture
def gate(monkeypatch):
    """Makes a removal wait before it starts, so tests can act while it is 'running'."""
    real, release, started = ingest_live.remove_folder, threading.Event(), threading.Event()

    def slow(*args, **kwargs):
        started.set()
        release.wait(10)
        return real(*args, **kwargs)

    monkeypatch.setattr(ingest_live, "remove_folder", slow)
    yield started, release
    release.set()


def test_preview_counts_what_is_stored_for_the_folder(seeded):
    r = preview(seeded)
    assert r.status_code == 200
    c = r.json()
    assert (c["name"], c["documents"], c["errors"], c["flags"], c["runs"], c["raw_files"], c["blocked"], c["indexing"]) == (
        "paypal", 2, 0, 0, 0, 2, False, [])
    assert c["chunks"] == c["keyword_rows"] > 0
    assert set(c) == {"name", "documents", "chunks", "keyword_rows", "flags", "errors", "raw_files", "failed_folders", "runs",
                      "runs_shrunk", "testset_questions", "indexing", "blocked"}
    assert preview(seeded, "top-level files").json()["documents"] == 1


def test_preview_changes_nothing_and_an_unknown_folder_is_404(seeded):
    before = (seeded.app.state.stores.vector.count(), doc_names(seeded))
    preview(seeded)
    assert (seeded.app.state.stores.vector.count(), doc_names(seeded)) == before
    assert preview(seeded, "nothing-here").status_code == 404


@pytest.mark.parametrize("name", ["", "a/b", "x" * 201, "bad\nname", "bad\x00name", "   "])
def test_a_bad_name_is_422(seeded, name):
    assert preview(seeded, name).status_code == 422
    body = {"name": name, "confirm_name": name, "expected": {"documents": 0, "chunks": 0}}
    assert seeded.post("/ingest/folders/remove", json=body).status_code == 422


def test_removal_runs_as_a_job_and_deletes_what_the_preview_said(seeded):
    state = seeded.app.state
    assert any(s.startswith("paypal/") for s in search_sources(seeded))
    c = preview(seeded).json()
    chunks_before = state.stores.vector.count()
    r = remove(seeded)
    assert r.status_code == 202
    job = wait_job(seeded, r.json()["job_id"])
    assert job["status"] == "done" and job["error"] is None and job["kind"] == "remove-folder"
    assert (job["done"], job["total"], job["message"]) == (2, 2, "Done")
    assert job["result"] == c
    assert chunks_before - state.stores.vector.count() == c["chunks"]
    assert doc_names(seeded) == {"stripe/charges.md", "top.md"}
    assert preview(seeded).status_code == 404  # nothing left: the folder is gone from the map
    assert search_sources(seeded) and not any(s.startswith("paypal/") for s in search_sources(seeded))


def test_removing_again_after_a_finished_removal_is_404_and_the_folder_can_be_ingested_again(seeded, tmp_path):
    wait_job(seeded, remove(seeded).json()["job_id"])
    assert seeded.post("/ingest/folders/remove", json={"name": "paypal", "confirm_name": "paypal", "expected": {"documents": 0, "chunks": 0}}).status_code == 404
    ingest(seeded, tmp_path, ["paypal/refunds.md", "paypal/disputes.md"], run_id="again")
    assert preview(seeded).json()["documents"] == 2
    wait_job(seeded, remove(seeded).json()["job_id"])  # the folder is not stuck as "being removed"
    assert preview(seeded).status_code == 404


def test_the_name_typed_must_match(seeded):
    body = {"name": "paypal", "confirm_name": "paypa", "expected": {"documents": 2, "chunks": 1}}
    assert seeded.post("/ingest/folders/remove", json=body).status_code == 422
    assert preview(seeded).json()["documents"] == 2


def test_the_counts_must_match_the_preview(seeded, tmp_path):
    p = preview(seeded).json()
    ingest(seeded, tmp_path, ["paypal/refunds.md"], run_id="again", force=True)  # same files again: chunks are rewritten, counts stay
    body = {"name": "paypal", "confirm_name": "paypal", "expected": {"documents": p["documents"] + 1, "chunks": p["chunks"]}}
    r = seeded.post("/ingest/folders/remove", json=body)
    assert r.status_code == 409 and "Preview again" in r.json()["detail"]
    assert preview(seeded).json()["documents"] == 2  # nothing was removed, and the folder is free again
    assert wait_job(seeded, remove(seeded).json()["job_id"])["status"] == "done"


def test_a_folder_with_a_file_being_indexed_is_refused_in_preview_and_removal(seeded):
    live = ingest_live._live(SimpleNamespace(app=seeded.app))
    live._add(LiveRun("busy", ["paypal/refunds.md"]))
    c = preview(seeded).json()
    assert c["blocked"] is True and c["indexing"] == ["paypal/refunds.md"]
    assert preview(seeded, "stripe").json()["blocked"] is False
    r = remove(seeded)
    assert r.status_code == 409 and "indexed" in r.json()["detail"]
    assert preview(seeded).json()["documents"] == 2
    stripe = remove(seeded, "stripe")
    assert stripe.status_code == 202
    assert wait_job(seeded, stripe.json()["job_id"])["status"] == "done"


def test_a_running_ingest_in_the_records_blocks_the_removal(seeded):
    seeded.app.state.records.update("ingest_runs", "seed", {"status": "running"})  # a command-line run in another process
    assert preview(seeded).json()["blocked"] is True
    assert remove(seeded).status_code == 409


def test_one_removal_per_folder_at_a_time(seeded, gate):
    started, release = gate
    first = remove(seeded)
    assert first.status_code == 202 and started.wait(5)
    body = {"name": "paypal", "confirm_name": "paypal", "expected": {"documents": 2, "chunks": 1}}
    again = seeded.post("/ingest/folders/remove", json=body)
    assert again.status_code == 409 and "already being removed" in again.json()["detail"]
    other = remove(seeded, "stripe")  # another folder is not blocked
    assert other.status_code == 202
    assert seeded.get(f"/jobs/{first.json()['job_id']}").json()["status"] == "running"
    release.set()
    assert [wait_job(seeded, r.json()["job_id"])["status"] for r in (first, other)] == ["done", "done"]


def test_upload_and_reindex_into_a_folder_under_removal_are_refused(seeded, gate, tmp_data_dir):
    started, release = gate
    removal = remove(seeded, "top-level files")
    assert removal.status_code == 202 and started.wait(5)
    r = seeded.post("/ingest/upload", files=[("files", ("new.md", MD, "application/octet-stream"))])
    assert r.status_code == 409 and "being removed" in r.json()["detail"]
    assert not (tmp_data_dir / "uploads").exists() or not any((tmp_data_dir / "uploads").iterdir())  # no staging left behind
    r = seeded.post("/ingest/reindex", json={"files": ["top.md"]})
    assert r.status_code == 409
    assert not (tmp_data_dir / "uploads").exists() or not any((tmp_data_dir / "uploads").iterdir())
    other = seeded.post("/ingest/reindex", json={"files": ["stripe/charges.md"]})
    assert other.status_code == 202  # another folder is fine
    events_of(seeded, other.json()["run_id"])
    release.set()
    assert wait_job(seeded, removal.json()["job_id"])["status"] == "done"
    r = seeded.post("/ingest/upload", files=[("files", ("new.md", MD, "application/octet-stream"))])
    assert r.status_code == 202  # the removal is over
    events_of(seeded, r.json()["run_id"])


def test_a_failing_removal_ends_as_a_failed_job_and_frees_the_folder(seeded, monkeypatch):
    real, calls = ingest_live.remove_folder, []

    def boom_once(*a, **k):
        calls.append(1)
        if len(calls) == 1:
            raise OSError("cannot delete /some/private/place/file.md")
        return real(*a, **k)

    monkeypatch.setattr(ingest_live, "remove_folder", boom_once)
    job = wait_job(seeded, remove(seeded).json()["job_id"])
    assert job["status"] == "failed" and "OSError" in job["error"] and "/some/private" not in job["error"]
    assert wait_job(seeded, remove(seeded).json()["job_id"])["status"] == "done"  # the folder is free; running it again works


def test_an_unknown_job_is_404(client):
    assert client.get("/jobs/doesnotexist").status_code == 404


def test_only_developers_can_preview_remove_or_poll(seeded, monkeypatch):
    monkeypatch.setattr(auth, "current_user", lambda request: auth.AuthUser("someone", "user"))
    body = {"name": "paypal", "confirm_name": "paypal", "expected": {"documents": 2, "chunks": 1}}
    assert preview(seeded).status_code == 403
    assert seeded.post("/ingest/folders/remove", json=body).status_code == 403
    assert seeded.get("/jobs/abc").status_code == 403
    monkeypatch.setattr(auth, "current_user", lambda request: auth.AuthUser("someone", "developer"))
    assert preview(seeded).status_code == 200
