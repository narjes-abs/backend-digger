"""Re-index and delete keep the stores and the record consistent when a write fails (risk review #12)."""

import pytest
from fastapi.testclient import TestClient
from test_ingest_live import MD, TXT, counts, events_of, upload

from core.ingest.loaders._common import make_doc_id
from core.logs import reset_loggers

SHORT = "# Orders\n" + "The orders endpoint lists orders for a customer. " * 8


@pytest.fixture
def api(tmp_data_dir, monkeypatch):
    for key, sub in (("DB_DIR", "db"), ("LOGS_DIR", "logs"), ("FAILED_DIR", "failed"), ("RAW_DIR", "raw")):
        monkeypatch.setenv(key, str(tmp_data_dir / sub))
    monkeypatch.setenv("DATA_DIR", str(tmp_data_dir))
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    reset_loggers()
    from api.app import create_app

    with TestClient(create_app(), raise_server_exceptions=False) as c:
        yield c
    reset_loggers()


def _doc(api, name):
    return next(d for d in api.get("/ingest/documents").json() if d["name"] == name)


def test_reindex_with_fewer_chunks_leaves_no_stale_chunks(api):
    events_of(api, upload(api, [("orders.md", MD)]))
    before = _doc(api, "orders.md")["chunks"]
    events_of(api, upload(api, [("orders.md", SHORT)]))
    doc = _doc(api, "orders.md")
    assert doc["chunks"] < before
    assert counts(api) == (doc["chunks"], doc["chunks"])


def test_record_is_marked_indexing_while_chunks_are_written(api):
    events_of(api, upload(api, [("orders.md", MD)]))
    seen = []
    vector = api.app.state.stores.vector
    real = vector.upsert_with_vectors

    def spy(*a, **k):
        seen.append(api.app.state.records.get("documents", make_doc_id("orders.md"))["status"])
        return real(*a, **k)

    vector.upsert_with_vectors = spy
    events_of(api, upload(api, [("orders.md", SHORT)]))
    assert seen == ["indexing"]  # a restart here must not leave an 'indexed' record behind


def test_failed_write_clears_the_document_and_the_record_says_so(api):
    events_of(api, upload(api, [("orders.md", MD), ("pay.txt", TXT)]))
    other = _doc(api, "pay.txt")["chunks"]
    keywords = api.app.state.stores.keyword
    real = keywords.upsert

    def boom(*a, **k):
        raise RuntimeError("disk full")

    keywords.upsert = boom
    events_of(api, upload(api, [("orders.md", SHORT)]))
    keywords.upsert = real
    doc = _doc(api, "orders.md")
    assert doc["status"] == "failed" and doc["chunks"] == 0 and doc["error"] == "write_failed"
    assert counts(api) == (other, other)  # nothing of orders.md is left in either store; pay.txt is untouched
    rec = api.app.state.records.get("documents", make_doc_id("orders.md"))
    assert rec["sha256"] is None  # the retry is not skipped as 'unchanged'
    events_of(api, upload(api, [("orders.md", SHORT)]))
    assert _doc(api, "orders.md")["status"] == "indexed"


def test_failed_delete_leaves_a_retryable_failed_record(api):
    events_of(api, upload(api, [("orders.md", MD)]))
    doc_id = make_doc_id("orders.md")
    keywords = api.app.state.stores.keyword
    real = keywords.delete_where

    def boom(**k):
        raise RuntimeError("locked")

    keywords.delete_where = boom
    assert api.delete(f"/ingest/documents/{doc_id}").status_code == 500
    keywords.delete_where = real
    doc = _doc(api, "orders.md")
    assert doc["status"] == "failed" and doc["error"] == "delete_incomplete"
    assert api.delete(f"/ingest/documents/{doc_id}").status_code == 200
    assert counts(api) == (0, 0)


def test_startup_marks_documents_left_indexing_as_failed(tmp_data_dir, monkeypatch):
    from core.ingest.reindex import fail_stale_runs
    from core.storage import SQLiteRecordStore

    rec = SQLiteRecordStore(tmp_data_dir / "records.sqlite")
    rec.insert("ingest_runs", {"run_id": "r1", "name": "x", "started_at": "2026-01-01T00:00:00.000Z", "status": "running"})
    rec.insert("documents", {"doc_id": "d1", "source": "a.md", "status": "indexing", "last_run_id": "r1"})
    monkeypatch.setenv("DATA_DIR", str(tmp_data_dir))
    fail_stale_runs(rec)
    d = rec.get("documents", "d1")
    assert d["status"] == "failed" and d["error_code"] == "interrupted"
    rec.close()
