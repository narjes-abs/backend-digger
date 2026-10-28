"""Core use cases behind POST /ingest/reindex and GET /ingest/failed, called directly."""

import pytest

from core.config import get_settings
from core.ingest.failed import files_in, list_failed
from core.ingest.loaders._common import make_doc_id
from core.ingest.reindex import ReindexRejected, discard_jobs, plan_reindex
from core.storage import SQLiteRecordStore


@pytest.fixture
def records(tmp_data_dir, monkeypatch):
    for key, sub in (("DB_DIR", "db"), ("LOGS_DIR", "logs"), ("FAILED_DIR", "failed"), ("RAW_DIR", "raw")):
        monkeypatch.setenv(key, str(tmp_data_dir / sub))
    monkeypatch.setenv("DATA_DIR", str(tmp_data_dir))
    rec = SQLiteRecordStore(tmp_data_dir / "records.sqlite")
    yield rec
    rec.close()


def _doc(records, name, run_id="r1"):
    records.insert("documents", {"doc_id": make_doc_id(name), "source": name, "last_run_id": run_id})


def _keep(name, run_id="r1", text="x"):
    p = get_settings().raw_dir / run_id / name
    p.parent.mkdir(parents=True)
    p.write_text(text)


def test_plan_reindex_groups_by_run_name_and_copies(records, tmp_data_dir):
    records.insert("ingest_runs", {"run_id": "r1", "name": "", "started_at": "2026-01-01T00:00:00.000Z"})
    _doc(records, "a.md")
    _doc(records, "gone.md", run_id="r9")  # no kept original
    _keep("a.md", text="hello")
    plan = plan_reindex(records, None, None, force=True, step_delay_s=1.2)
    (job,) = plan.jobs
    assert job.name == "Uploaded files" and job.files == ["a.md"] and job.force and job.step_delay_s == 1.2
    assert job.paths[0].read_text() == "hello" and job.paths[0].is_relative_to(tmp_data_dir / "uploads")
    assert plan.skipped == [{"doc_id": make_doc_id("gone.md"), "name": "gone.md", "reason": "The original file is not kept."}]
    discard_jobs(plan.jobs)
    assert not job.root.exists()


def test_plan_reindex_rejections(records):
    with pytest.raises(ReindexRejected, match="no documents") as e:
        plan_reindex(records, None, None)
    assert not e.value.not_found
    with pytest.raises(ReindexRejected, match="not valid"):
        plan_reindex(records, ["../x"], None)
    with pytest.raises(ReindexRejected, match="not found") as e:
        plan_reindex(records, ["abc"], None)
    assert e.value.not_found
    _doc(records, "a.md")
    with pytest.raises(ReindexRejected, match="No original file") as e:
        plan_reindex(records, None, ["a.md"])
    assert not e.value.not_found


def test_list_failed_joins_quarantine_and_files(records, tmp_data_dir):
    folder = tmp_data_dir / "failed" / "r1" / "bad.json"
    folder.mkdir(parents=True)
    (folder / "error.json").write_text("{}")
    records.insert("ingest_errors", {"run_id": "r1", "file": "bad.json", "code": "c", "message": "m",
                                     "at": "2026-01-01T00:00:01.000Z", "failed_dir": "failed/r1/bad.json", "stage": "loading"})
    records.insert("ingest_flags", {"run_id": "r1", "file": "bad.json", "at": "2026-01-01T00:00:02.000Z"})
    records.insert("ingest_flags", {"run_id": "r2", "file": "other.md", "at": "2026-01-01T00:00:03.000Z"})
    out = list_failed(records)
    assert out["errors"][0]["files"] == ["failed/r1/bad.json/error.json"] and out["errors"][0]["run_name"] == ""
    by_file = {f["file"]: f for f in out["flags"]}
    assert by_file["bad.json"]["failed_dir"] == "failed/r1/bad.json" and by_file["bad.json"]["files"]
    assert by_file["other.md"]["failed_dir"] is None and by_file["other.md"]["files"] == []


def test_files_in_stays_inside_failed_dir(tmp_data_dir):
    (tmp_data_dir / "secret").mkdir()
    (tmp_data_dir / "secret" / "s.txt").write_text("x")
    failed = tmp_data_dir / "failed"
    failed.mkdir()
    assert files_in(tmp_data_dir, failed, "secret") == [] and files_in(tmp_data_dir, failed, None) == []


def test_list_failed_messages_hide_absolute_paths(records):
    records.insert("ingest_errors", {"run_id": "r1", "file": "a.txt", "code": "parse_failed", "stage": "loading",
                                     "at": "2026-01-01T00:00:00.000Z", "failed_dir": None,
                                     "message": "cannot read file: Error loading /home/you/proj/data/uploads/r1/a.txt"})
    (err,) = list_failed(records)["errors"]
    assert err["message"] == "cannot read file: Error loading a.txt"


def test_list_failed_errors_carry_their_log_line(records, monkeypatch):
    records.insert("ingest_errors", {"run_id": "r1", "file": "a.txt", "code": "x", "stage": "loading",
                                     "at": "2026-01-01T00:00:00.000Z", "failed_dir": None, "message": "m"})
    records.insert("ingest_errors", {"run_id": "r2", "file": "b.txt", "code": "x", "stage": "loading",
                                     "at": "2026-01-02T00:00:00.000Z", "failed_dir": None, "message": "m"})
    monkeypatch.setattr("core.ingest.failed.file_entries", lambda: {("r1", "a.txt"): {"line": 42, "phase": "Loading"}})
    by_file = {e["file"]: e for e in list_failed(records)["errors"]}
    assert (by_file["a.txt"]["log_line"], by_file["a.txt"]["phase"]) == (42, "Loading")
    assert by_file["b.txt"]["log_line"] is None


def test_failed_document_carries_the_time_of_its_failure(records):
    from core.ingest.catalog import list_documents
    records.insert("documents", {"doc_id": "d1", "source": "a.txt", "status": "failed", "last_run_id": "r2", "error_code": "x"})
    records.insert("documents", {"doc_id": "d2", "source": "b.txt", "status": "indexed", "last_run_id": "r2", "indexed_at": "2026-01-01T00:00:00.000Z"})
    for run, at in (("r1", "2026-01-01T00:00:00.000Z"), ("r2", "2026-01-03T00:00:00.000Z")):
        records.insert("ingest_errors", {"run_id": run, "file": "a.txt", "code": "x", "stage": "loading", "at": at, "failed_dir": None, "message": "m"})
    docs = {d["name"]: d for d in list_documents(records)}
    assert docs["a.txt"]["failed_at"] == "2026-01-03T00:00:00.000Z"
    assert docs["b.txt"]["failed_at"] is None
