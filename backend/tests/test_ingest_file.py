import threading

from core.config import get_settings
from core.ingest.pipeline import FileResult, IngestStores, ingest_file
from tests import test_pipeline

env, docs_dir = test_pipeline.env, test_pipeline.docs_dir  # the shared fixtures


def _go(env, path, root, force=False):
    """Drive ingest_file by hand: its events and its FileResult."""
    stores = IngestStores(env["vector_store"], env["record_store"], env["keyword_store"])
    gen = ingest_file(path, root, run_id="r1", embeddings=env["embeddings"], stores=stores, settings=get_settings(),
                      limiter=threading.BoundedSemaphore(2), force=force)
    events = []
    while True:
        try:
            events.append(next(gen))
        except StopIteration as stop:
            return events, stop.value


def test_success_returns_chunk_count_and_writes_everything(env, docs_dir):
    events, result = _go(env, docs_dir / "a.md", docs_dir)
    assert result == FileResult(chunks=result.chunks, failed=False) and result.chunks > 0
    assert [e.data.stage for e in events if e.data.status == "done"][-1] == "saving"
    assert env["vector_store"].count() == result.chunks
    assert env["record_store"].query("documents")[0]["status"] == "indexed"
    assert not env["record_store"].query("ingest_errors")


def test_unchanged_file_returns_empty_result_and_marks_stages_done(env, docs_dir):
    _go(env, docs_dir / "a.md", docs_dir)
    events, result = _go(env, docs_dir / "a.md", docs_dir)
    assert result == FileResult()
    assert [e.data.message for e in events[1:]] == ["unchanged"] * 5
    _, forced = _go(env, docs_dir / "a.md", docs_dir, force=True)
    assert forced.chunks > 0


def test_failure_ends_with_failed_and_error_events_and_is_recorded(env, docs_dir):
    (docs_dir / "bad.json").write_text("{not json")
    events, result = _go(env, docs_dir / "bad.json", docs_dir)
    assert result == FileResult(chunks=0, failed=True)
    assert [(e.type, getattr(e.data, "status", None)) for e in events[-2:]] == [
        ("ingest_progress", "failed"), ("ingest_error", None)]
    assert events[-1].data.code == "parse_failed"
    assert [e["code"] for e in env["record_store"].query("ingest_errors")] == ["parse_failed"]
    assert env["record_store"].query("documents")[0]["status"] == "failed"
    assert (env["failed"] / "r1" / "bad.json" / "original.json").exists()


def test_unreadable_file_fails_at_received(env, docs_dir):
    events, result = _go(env, docs_dir / "missing.md", docs_dir)
    assert result.failed and events[0].data.stage == "received" and events[0].data.status == "failed"
    assert events[-1].data.code == "parse_failed"


def test_default_stores_keep_the_ones_given(env):
    stores = IngestStores.default(env["embeddings"], env["vector_store"], env["record_store"], env["keyword_store"])
    assert (stores.vector, stores.records, stores.keywords) == (
        env["vector_store"], env["record_store"], env["keyword_store"])
