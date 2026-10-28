import json
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from core.ingest.live import LiveRuns
from core.ingest.loaders._common import make_doc_id
from core.logs import reset_loggers

MD = "# Orders\n" + "The orders endpoint lists orders for a customer. " * 40
TXT = "Payments are captured after authorization by the gateway. " * 30


@pytest.fixture
def client(tmp_data_dir, monkeypatch):
    for key, sub in (("DB_DIR", "db"), ("LOGS_DIR", "logs"), ("FAILED_DIR", "failed"), ("RAW_DIR", "raw")):
        monkeypatch.setenv(key, str(tmp_data_dir / sub))
    monkeypatch.setenv("DATA_DIR", str(tmp_data_dir))
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    reset_loggers()
    from api.app import create_app

    with TestClient(create_app(), raise_server_exceptions=False) as c:
        yield c
    reset_loggers()


def events_of(client, run_id):
    with client.stream("GET", f"/ingest/runs/{run_id}/events") as r:
        assert r.status_code == 200
        assert r.headers["content-type"].startswith("text/event-stream")
        lines = [ln for ln in r.iter_lines() if ln.startswith("data: ")]
    return [json.loads(ln[6:]) for ln in lines]


def upload(client, files):
    r = client.post("/ingest/upload", files=[("files", (n, c, "application/octet-stream")) for n, c in files])
    assert r.status_code == 202, r.text
    return r.json()["run_id"]


def counts(client):
    s = client.app.state.stores
    return s.vector.count(), s.keyword.count()


def test_upload_streams_events_and_writes_records(client, tmp_data_dir):
    run_id = upload(client, [("orders.md", MD), ("pay.txt", TXT), ("bad.json", "{not json")])
    events = events_of(client, run_id)
    assert [e["seq"] for e in events] == list(range(len(events)))
    assert all(e["session_id"] == run_id and e["v"] == 1 for e in events)
    assert events[-1]["type"] == "ingest_done"
    assert events[-1]["data"]["files"] == 3 and events[-1]["data"]["failed"] == 1
    assert {e["data"]["file"] for e in events if e["type"] == "ingest_error"} == {"bad.json"}
    stages = [e["data"]["stage"] for e in events if e["type"] == "ingest_progress" and e["data"]["file"] == "orders.md"
              and e["data"]["status"] == "done"]
    assert stages == ["received", "loading", "chunking", "embedding", "writing_vectors", "saving"]

    docs = {d["name"]: d for d in client.get("/ingest/documents").json()}
    assert docs["orders.md"]["status"] == "indexed" and docs["orders.md"]["chunks"] > 0
    assert docs["bad.json"]["status"] == "failed"
    assert docs["orders.md"]["source"] == "Uploaded files"
    vec, kw = counts(client)
    assert vec == kw == docs["orders.md"]["chunks"] + docs["pay.txt"]["chunks"]
    assert (tmp_data_dir / "raw" / run_id / "orders.md").is_file()  # originals kept
    assert not (tmp_data_dir / "uploads" / run_id).exists()  # staging folder cleaned up


def test_late_client_gets_replay_from_records(client):
    run_id = upload(client, [("orders.md", MD)])
    first = events_of(client, run_id)
    client.app.state.live_runs = LiveRuns()  # as after a restart: only the records remain
    again = events_of(client, run_id)
    assert again[-1] == {**first[-1], "seq": again[-1]["seq"]}
    done = [(e["data"]["stage"], e["data"]["status"]) for e in again if e["type"] == "ingest_progress"]
    assert done == [(s, "done") for s in ("received", "loading", "chunking", "embedding", "writing_vectors", "saving")]
    assert client.get("/ingest/runs/nope/events").status_code == 404


def test_upload_validation(client, tmp_data_dir, monkeypatch):
    r = client.post("/ingest/upload", files=[("files", ("notes.docx", b"x", "application/octet-stream"))])
    assert r.status_code == 422 and "notes.docx" in r.json()["detail"] and "unsupported" in r.json()["detail"]
    r = client.post("/ingest/upload", files=[("files", ("a.md", b"x", "text/plain")), ("files", ("a.md", b"y", "text/plain"))])
    assert r.status_code == 422 and "twice" in r.json()["detail"]
    assert client.post("/ingest/upload").status_code == 422
    monkeypatch.setenv("MAX_UPLOAD_MB", "1")
    r = client.post("/ingest/upload", files=[("files", ("big.txt", b"a" * (1024 * 1024 + 1), "text/plain"))])
    assert r.status_code == 413 and "1 MB" in r.json()["detail"]
    assert not (tmp_data_dir / "uploads").exists() or not list((tmp_data_dir / "uploads").iterdir())


def test_upload_filename_cannot_escape(client, tmp_data_dir):
    run_id = upload(client, [("../../evil.md", MD)])
    events_of(client, run_id)
    names = [d["name"] for d in client.get("/ingest/documents").json()]
    assert names == ["evil.md"]
    assert not (tmp_data_dir.parent / "evil.md").exists() and not (tmp_data_dir / "evil.md").exists()


def test_delete_removes_from_both_stores_and_keeps_original(client, tmp_data_dir):
    run_id = upload(client, [("orders.md", MD), ("pay.txt", TXT)])
    events_of(client, run_id)
    before = counts(client)
    doc = next(d for d in client.get("/ingest/documents").json() if d["name"] == "orders.md")
    assert doc["id"] == make_doc_id("orders.md")
    r = client.delete(f"/ingest/documents/{doc['id']}")
    assert r.status_code == 200 and r.json()["chunks"] == doc["chunks"]
    assert counts(client) == (before[0] - doc["chunks"], before[1] - doc["chunks"])
    assert [d["name"] for d in client.get("/ingest/documents").json()] == ["pay.txt"]
    assert (tmp_data_dir / "raw" / run_id / "orders.md").is_file()
    assert client.delete(f"/ingest/documents/{doc['id']}").status_code == 404
    assert client.delete("/ingest/documents/..%2Fx").status_code == 404


def test_reindex_one_failed_file_and_all(client):
    run_id = upload(client, [("orders.md", MD), ("bad.json", "{not json")])
    events_of(client, run_id)
    r = client.post("/ingest/reindex", json={"files": ["bad.json"]})
    assert r.status_code == 202 and r.json()["files"] == ["bad.json"]
    assert set(r.json()) == {"run_id", "run_ids", "files", "skipped"} and r.json()["run_ids"] == [r.json()["run_id"]]
    assert r.json()["skipped"] == []
    ev = events_of(client, r.json()["run_id"])
    assert ev[-1]["type"] == "ingest_done" and ev[-1]["data"]["failed"] == 1
    # unchanged files are skipped by hash unless forced; force re-embeds them
    r = client.post("/ingest/reindex", json={"force": True})
    assert sorted(r.json()["files"]) == ["bad.json", "orders.md"]
    events = events_of(client, r.json()["run_id"])
    msgs = [e["data"]["message"] for e in events if e["type"] == "ingest_progress" and e["data"]["file"] == "orders.md"]
    assert "unchanged" not in msgs
    vec, kw = counts(client)
    assert vec == kw > 0  # old chunks replaced, not duplicated
    docs = {d["name"]: d["source"] for d in client.get("/ingest/documents").json()}
    assert set(docs.values()) == {"Uploaded files"}


def test_reindex_errors(client):
    assert client.post("/ingest/reindex", json={}).status_code == 422  # nothing to re-index
    r = client.post("/ingest/reindex", json={"doc_ids": ["abc"]})
    assert r.status_code == 404 and r.json() == {"detail": "Document not found."}
    assert client.post("/ingest/reindex", json={"doc_ids": ["../x"]}).status_code == 422


def test_sources_documents_filter_and_stale(client):
    events_of(client, upload(client, [("orders.md", MD), ("bad.json", "{x")]))
    records = client.app.state.records
    old = (datetime.now(UTC) - timedelta(days=10)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    records.update("documents", make_doc_id("orders.md"), {"indexed_at": old})
    assert [d["name"] for d in client.get("/ingest/documents", params={"status": "stale"}).json()] == ["orders.md"]
    assert [d["name"] for d in client.get("/ingest/documents", params={"status": "failed"}).json()] == ["bad.json"]
    assert client.get("/ingest/documents", params={"status": "weird"}).status_code == 422
    (src,) = client.get("/ingest/sources").json()
    assert src["name"] == "Uploaded files" and src["kind"] == "file_upload" and src["documents"] == 2
    assert src["failed"] == 1 and src["stale_docs"] == 1 and src["status"] == "failed"
    assert src["chunks"] > 0 and src["last_indexed"] == old


def _record_jobs(client, monkeypatch):
    jobs = []
    sleeps = []
    original = LiveRuns.submit

    def spy(self, js, *a, **k):
        jobs.extend(js)
        return original(self, js, *a, **k)

    monkeypatch.setattr(LiveRuns, "submit", spy)
    monkeypatch.setattr("core.ingest.pipeline._sleep", lambda s: sleeps.append(s))
    return jobs, sleeps


def test_upload_slow_flag_sets_step_delay(client, monkeypatch):
    jobs, sleeps = _record_jobs(client, monkeypatch)
    plain = client.post("/ingest/upload", files=[("files", ("a.md", MD, "text/plain"))])
    assert plain.status_code == 202
    events_of(client, plain.json()["run_id"])
    assert jobs[-1].step_delay_s == 0.0 and sleeps == []
    slow = client.post("/ingest/upload?slow=true", files=[("files", ("b.md", MD + "x", "text/plain"))])
    assert slow.status_code == 202
    events_of(client, slow.json()["run_id"])
    assert jobs[-1].step_delay_s == 1.2 and sleeps and set(sleeps) == {1.2}
    bad = client.post("/ingest/upload?slow=maybe", files=[("files", ("c.md", MD, "text/plain"))])
    assert bad.status_code == 422


def test_reindex_slow_flag_sets_step_delay(client, monkeypatch):
    events_of(client, upload(client, [("orders.md", MD)]))
    jobs, sleeps = _record_jobs(client, monkeypatch)
    r = client.post("/ingest/reindex", json={"force": True})
    assert r.status_code == 202
    events_of(client, r.json()["run_id"])
    assert jobs[-1].step_delay_s == 0.0 and sleeps == []
    r = client.post("/ingest/reindex", json={"force": True, "slow": True})
    assert r.status_code == 202
    events_of(client, r.json()["run_id"])
    assert jobs[-1].step_delay_s == 1.2 and set(sleeps) == {1.2}


def test_delete_is_refused_while_the_document_is_being_indexed(client):
    from core.ingest.live import LiveRun

    run_id = upload(client, [("orders.md", MD)])
    events_of(client, run_id)
    doc_id = make_doc_id("orders.md")
    live = LiveRuns()
    live._add(LiveRun("busy-run", ["orders.md"]))  # a run that has not finished
    client.app.state.live_runs = live
    r = client.delete(f"/ingest/documents/{doc_id}")
    assert r.status_code == 409 and "orders.md" in r.json()["detail"]
    assert [d["name"] for d in client.get("/ingest/documents").json()] == ["orders.md"]
    live._runs["busy-run"].finished = True
    assert client.delete(f"/ingest/documents/{doc_id}").status_code == 200


def test_startup_fails_stale_ingest_runs_and_removes_staging(tmp_data_dir, monkeypatch):
    from api.app import create_app

    for key, sub in (("DB_DIR", "db"), ("LOGS_DIR", "logs"), ("FAILED_DIR", "failed"), ("RAW_DIR", "raw")):
        monkeypatch.setenv(key, str(tmp_data_dir / sub))
    monkeypatch.setenv("DATA_DIR", str(tmp_data_dir))
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    reset_loggers()
    with TestClient(create_app()) as first:
        rec = first.app.state.records
        rec.insert("ingest_runs", {"run_id": "stale1", "name": "Uploaded files", "started_at": "t", "files": 1, "status": "running"})
        rec.insert("ingest_runs", {"run_id": "ok1", "name": "Uploaded files", "started_at": "t", "files": 1, "status": "done"})
        for stage, status in (("received", "done"), ("loading", "running")):
            rec.upsert("ingest_stages", {"run_id": "stale1", "file": "a.md", "stage": stage, "status": status, "updated_at": "t"})
    for run_id in ("stale1", "ok1"):
        d = tmp_data_dir / "uploads" / run_id
        d.mkdir(parents=True)
        (d / "a.md").write_text("x")

    with TestClient(create_app()) as c:
        rec = c.app.state.records
        assert rec.get("ingest_runs", "stale1")["status"] == "failed"
        assert rec.get("ingest_runs", "ok1")["status"] == "done"
        stages = {s["stage"]: s["status"] for s in rec.query("ingest_stages", {"run_id": "stale1"})}
        assert stages == {"received": "done", "loading": "failed"}
        assert [e["data"]["code"] for e in events_of(c, "stale1") if e["type"] == "ingest_error"] == ["interrupted"]
    assert not (tmp_data_dir / "uploads" / "stale1").exists()
    assert (tmp_data_dir / "uploads" / "ok1").exists()
    reset_loggers()
