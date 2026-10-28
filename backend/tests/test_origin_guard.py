"""Cross-site writes are refused (risk review #17)."""

import pytest
from fastapi.testclient import TestClient
from test_ingest_live import MD

from api.app import CORS_ORIGINS
from core.logs import reset_loggers

GOOD = CORS_ORIGINS[0]
EVIL = "http://evil.example"
FILES = [("files", ("a.md", MD, "text/markdown"))]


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


def test_upload_from_a_foreign_origin_is_rejected_and_stores_nothing(api, tmp_data_dir):
    r = api.post("/ingest/upload", files=FILES, headers={"Origin": EVIL, "X-Requested-With": "backend-digger"})
    assert r.status_code == 403
    assert api.get("/ingest/documents").json() == []
    assert not (tmp_data_dir / "uploads").exists() or not list((tmp_data_dir / "uploads").iterdir())


def test_upload_from_a_foreign_origin_without_the_header_is_rejected(api):
    assert api.post("/ingest/upload", files=FILES, headers={"Origin": EVIL}).status_code == 403


def test_upload_from_the_own_front_end_is_allowed(api):
    r = api.post("/ingest/upload", files=FILES, headers={"Origin": GOOD, "X-Requested-With": "backend-digger"})
    assert r.status_code == 202


def test_upload_from_the_own_origin_needs_the_preflight_header(api):
    assert api.post("/ingest/upload", files=FILES, headers={"Origin": GOOD}).status_code == 403


def test_scripts_without_an_origin_still_work(api):
    assert api.post("/ingest/upload", files=FILES).status_code == 202


@pytest.mark.parametrize("method,path", [("DELETE", "/ingest/documents/abc"), ("POST", "/ingest/reindex"),
                                         ("POST", "/eval/runs"), ("DELETE", "/eval/runs/x"), ("PUT", "/eval/testset")])
def test_other_writes_reject_a_foreign_origin(api, method, path):
    r = api.request(method, path, headers={"Origin": EVIL}, json={})
    assert r.status_code == 403


def test_reads_and_the_preflight_are_not_blocked(api):
    assert api.get("/ingest/documents", headers={"Origin": EVIL}).status_code == 200
    r = api.options("/ingest/upload", headers={"Origin": GOOD, "Access-Control-Request-Method": "POST",
                                                  "Access-Control-Request-Headers": "x-requested-with"})
    assert r.status_code == 200 and r.headers["access-control-allow-origin"] == GOOD
    r = api.options("/ingest/upload", headers={"Origin": EVIL, "Access-Control-Request-Method": "POST",
                                                  "Access-Control-Request-Headers": "x-requested-with"})
    assert "access-control-allow-origin" not in r.headers
