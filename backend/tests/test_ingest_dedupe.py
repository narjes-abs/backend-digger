"""Remove or merge near-identical chunk pairs (core.ingest.dedupe)."""
import pytest

from core.ingest.dedupe import DedupeError, dedupe_chunks
from tests.test_ingest_merge import E, stores  # noqa: F401


def two_docs(stores):
    records, keyword, vector, doc = stores
    doc("K", "k.md", [("alpha", E[0]), ("beta", E[1])])
    doc("D", "d.md", [("alpha copy", [0.99, 0.01, 0]), ("gamma", E[2])])
    return records, keyword, vector


def test_dry_run_counts_and_writes_nothing(stores):
    records, keyword, vector = two_docs(stores)
    out = dedupe_chunks("remove", [("K:0", "D:0")], records, vector, keyword, dry_run=True)
    assert (out["chunks_removed"], out["skipped"], out["dry_run"]) == (1, 0, True)
    assert "D:0" in vector.rows and records.get("documents", "D")["chunks"] == 2


def test_remove_deletes_the_drop_chunk_everywhere(stores):
    records, keyword, vector = two_docs(stores)
    out = dedupe_chunks("remove", [("K:0", "D:0")], records, vector, keyword, dry_run=False)
    assert out["chunks_removed"] == 1 and out["chunks_merged"] == 0
    assert "D:0" not in vector.rows and "K:0" in vector.rows
    assert vector.rows["K:0"][0] == "alpha"
    assert records.get("documents", "D")["chunks"] == 1 and records.get("documents", "K")["chunks"] == 2
    assert keyword.get_many(["D:0", "K:0"]).keys() == {"K:0"}


def test_merge_keeps_both_texts_and_a_mean_vector(stores):
    records, keyword, vector = two_docs(stores)
    out = dedupe_chunks("merge", [("K:0", "D:0")], records, vector, keyword, dry_run=False)
    assert out["chunks_merged"] == 1
    text, _, vec = vector.rows["K:0"]
    assert text == "alpha\n\nalpha copy" and "D:0" not in vector.rows
    assert abs(sum(x * x for x in vec) - 1.0) < 1e-6
    assert keyword.get_many(["K:0"])["K:0"][0] == "alpha\n\nalpha copy"


def test_pairs_below_the_threshold_or_with_a_gone_chunk_are_skipped(stores):
    records, keyword, vector = two_docs(stores)
    out = dedupe_chunks("remove", [("K:1", "D:1"), ("K:0", "D:0"), ("K:1", "D:0")], records, vector, keyword, dry_run=False)
    assert (out["chunks_removed"], out["skipped"]) == (1, 2)
    assert "D:1" in vector.rows


def test_two_close_copies_of_one_keep_both_merge(stores):
    """Merging the first copy moves the keep chunk's vector; the second copy is still judged on the stored vector,
    so a row the list offered (cosine >= threshold on the map) is not skipped by the call before it."""
    records, keyword, vector, doc = stores
    doc("K", "k.md", [("alpha", [1.0, 0, 0])])
    doc("D", "d.md", [("copy one", [0.975, 0.222, 0]), ("copy two", [0.975, -0.222, 0])])
    out = dedupe_chunks("merge", [("K:0", "D:0"), ("K:0", "D:1")], records, vector, keyword, dry_run=False)
    assert (out["chunks_removed"], out["skipped"]) == (2, 0)
    assert vector.rows["K:0"][0] == "alpha\n\ncopy one\n\ncopy two"


def test_bad_action_is_refused(stores):
    records, keyword, vector = two_docs(stores)
    with pytest.raises(DedupeError):
        dedupe_chunks("shred", [("K:0", "D:0")], records, vector, keyword)


# ---- through the real route (upload two copies -> preview -> remove) ----
from tests.test_ingest_live import client, events_of, upload  # noqa: E402,F401

COPY = "# Guide\n" + "The guide explains how orders are created and paid. " * 40


def test_remove_through_the_api_needs_a_matching_preview(client):
    events_of(client, upload(client, [("a.md", COPY), ("b.md", COPY)]))
    vector = client.app.state.stores.vector
    ids = sorted(vector.snapshot(with_vectors=False, with_documents=False)["ids"])
    by_doc = {}
    for i in ids:
        by_doc.setdefault(i.rsplit(":", 1)[0], []).append(i)
    (ka, *_), (kb, *_) = by_doc.values()
    body = {"action": "remove", "pairs": [{"keep_id": ka, "drop_id": kb}]}
    before = vector.count()

    assert client.post("/ingest/chunks/dedupe", json={**body, "dry_run": False}).status_code == 422
    preview = client.post("/ingest/chunks/dedupe", json=body).json()
    assert preview["dry_run"] and preview["chunks_removed"] == 1 and vector.count() == before
    assert client.post("/ingest/chunks/dedupe", json={**body, "dry_run": False, "expected_removed": 5}).status_code == 409
    done = client.post("/ingest/chunks/dedupe", json={**body, "dry_run": False, "expected_removed": 1})
    assert done.status_code == 200 and vector.count() == before - 1
    assert client.post("/ingest/chunks/dedupe", json={**body, "action": "shred"}).status_code == 422


def test_a_preview_is_not_blocked_by_a_document_being_written(client):
    from core.ingest.pipeline import _doc_lock

    events_of(client, upload(client, [("a.md", COPY), ("b.md", COPY)]))
    vector = client.app.state.stores.vector
    ids = sorted(vector.snapshot(with_vectors=False, with_documents=False)["ids"])
    by_doc = {}
    for i in ids:
        by_doc.setdefault(i.rsplit(":", 1)[0], []).append(i)
    (ka, *_), (kb, *_) = by_doc.values()
    body = {"action": "remove", "pairs": [{"keep_id": ka, "drop_id": kb}]}
    lock = _doc_lock(ka.rsplit(":", 1)[0])
    assert lock.acquire(blocking=False)
    try:
        assert client.post("/ingest/chunks/dedupe", json=body).status_code == 200
        assert client.post("/ingest/chunks/dedupe", json={**body, "dry_run": False, "expected_removed": 1}).status_code == 409
    finally:
        lock.release()
