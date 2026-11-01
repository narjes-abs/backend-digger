"""Per-chunk safety-scan flags (core.ingest.feeds.current_flags and GET /ingest/flags)."""

from core.ingest.feeds import current_flags
from core.storage import SQLiteRecordStore


def _store(tmp_path):
    rec = SQLiteRecordStore(tmp_path / "records.sqlite")
    for run, at in [("r1", "2026-01-01T00:00:00.000Z"), ("r2", "2026-01-02T00:00:00.000Z"), ("r3", "2026-01-03T00:00:00.000Z")]:
        rec.insert("ingest_runs", {"run_id": run, "name": run, "started_at": at, "files": 1, "chunks": 1, "failed": 0, "status": "done"})
    return rec


def _chunking(rec, run, file, message=""):
    rec.upsert("ingest_stages", {"run_id": run, "file": file, "stage": "chunking", "status": "done", "done": 1, "total": 1,
                                 "message": message, "updated_at": "x"})


def _flag(rec, run, file, idx, rule="long_base64", excerpt="e"):
    rec.insert("ingest_flags", {"run_id": run, "file": file, "chunk_index": idx, "location": "x", "rule": rule,
                                "excerpt": excerpt, "at": "t"})


def test_only_the_latest_chunking_run_of_a_file_counts(tmp_path):
    rec = _store(tmp_path)
    _chunking(rec, "r1", "a.json"); _flag(rec, "r1", "a.json", 3)  # stale: r2 chunked the file again
    _chunking(rec, "r2", "a.json"); _flag(rec, "r2", "a.json", 4)
    _chunking(rec, "r1", "b.json"); _flag(rec, "r1", "b.json", 0)  # r2 skipped it as unchanged: still current
    _chunking(rec, "r2", "b.json", "unchanged")
    got = current_flags(rec)
    assert [(f["file"], f["chunk_index"]) for f in got] == [("a.json", 4), ("b.json", 0)]


def test_one_row_per_rule_sorted_and_scrubbed(tmp_path):
    rec = _store(tmp_path)
    _chunking(rec, "r1", "a.json")
    _flag(rec, "r1", "a.json", 2, "long_base64", "see /Users/someone/project/x")
    _flag(rec, "r1", "a.json", 2, "hidden_unicode")
    _flag(rec, "r1", "a.json", 1, "instruction_override")
    got = current_flags(rec)
    assert [(f["chunk_index"], f["rule"]) for f in got] == [(1, "instruction_override"), (2, "hidden_unicode"), (2, "long_base64")]
    assert "someone" not in got[2]["excerpt"] and got[2]["run_id"] == "r1"


def test_no_flags(tmp_path):
    assert current_flags(_store(tmp_path)) == []
