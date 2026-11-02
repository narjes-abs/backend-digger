"""GET /wake: back to the allowed frontend with woke=1, never anywhere else (no open redirect)."""

from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient

from api.wake import wake_target

LIVE = "https://allowed.example"


@pytest.fixture
def api(tmp_data_dir, monkeypatch):
    for key, sub in (("DB_DIR", "db"), ("LOGS_DIR", "logs"), ("FAILED_DIR", "failed"), ("RAW_DIR", "raw")):
        monkeypatch.setenv(key, str(tmp_data_dir / sub))
    monkeypatch.setenv("DATA_DIR", str(tmp_data_dir))
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    import api.app as app_module

    monkeypatch.setattr(app_module, "CORS_ORIGINS", ["http://localhost:5173", LIVE])
    with TestClient(app_module.create_app(), raise_server_exceptions=False, follow_redirects=False) as c:
        yield c


def test_health_is_unchanged(api):
    assert api.get("/health").json() == {"status": "ok"}


def test_allowed_origin_redirects_with_woke(api):
    r = api.get("/wake", params={"return": f"{LIVE}/dev/pipeline"})
    assert r.status_code == 302
    assert r.headers["location"] == f"{LIVE}/dev/pipeline?woke=1"


def test_local_dev_origin_is_allowed(api):
    r = api.get("/wake", params={"return": "http://localhost:5173/"})
    assert r.status_code == 302 and r.headers["location"] == "http://localhost:5173/?woke=1"


def test_query_and_fragment_are_kept(api):
    r = api.get("/wake", params={"return": f"{LIVE}/dev?tab=a&x=1#top"})
    loc = urlsplit(r.headers["location"])
    assert r.status_code == 302 and loc.path == "/dev" and loc.fragment == "top"
    assert parse_qs(loc.query) == {"tab": ["a"], "x": ["1"], "woke": ["1"]}


def test_an_existing_woke_is_replaced_not_repeated(api):
    r = api.get("/wake", params={"return": f"{LIVE}/?woke=1"})
    assert r.headers["location"] == f"{LIVE}/?woke=1"


@pytest.mark.parametrize("bad", [
    "https://evil.example/",
    "http://allowed.example/",  # same host, other scheme
    "https://allowed.example:8443/",  # same host, other port
    "//evil.com",
    "//allowed.example/x",
    "javascript:alert(1)",
    "data:text/html,hi",
    "ftp://allowed.example/",
    "https://allowed.example@evil.com",
    "https://allowed.example@evil.com/x",
    "https://allowed.example:pw@evil.com",
    "https://allowed.example\\@evil.com",
    "https://evil.com\\.allowed.example",
    "/relative/path",
    "https://allowed.example/\r\nSet-Cookie: a=b",
    "https://allowed.example.evil.com/",
])
def test_other_targets_are_refused(api, bad):
    r = api.get("/wake", params={"return": bad})
    assert r.status_code == 400 and "location" not in r.headers


def test_missing_return_goes_to_the_first_live_origin(api):
    r = api.get("/wake")
    assert r.status_code == 302 and r.headers["location"] == f"{LIVE}/?woke=1"


def test_missing_return_with_only_local_origins_is_refused():
    assert wake_target(None, ["http://localhost:5173", "http://127.0.0.1:5173"]) is None
    assert wake_target("", ["http://localhost:5173"]) is None


def test_origin_match_ignores_case_and_default_port():
    assert wake_target("https://Allowed.Example:443/x", [LIVE]) == "https://Allowed.Example:443/x?woke=1"
