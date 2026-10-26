import pytest
from fastapi.testclient import TestClient

LINES = [
    "2026-10-25T11:05:00.000Z INFO  [agent] turn session=c ms=20",
    "2026-10-25T11:10:00.000Z ERROR [agent] turn failed session=d error=\"GraphRecursionError: limit\"",
    "Traceback (most recent call last):",
]


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LOGS_DIR", str(tmp_path))
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("DB_DIR", str(tmp_path / "db"))
    (tmp_path / "agent.log.1").write_text("2026-10-24T09:00:00.000Z INFO  [agent] older\n", encoding="utf-8")
    (tmp_path / "agent.log").write_text("\n".join(LINES) + "\n", encoding="utf-8")
    from api.app import create_app

    with TestClient(create_app(), raise_server_exceptions=False) as c:
        yield c


def test_areas_lists_all_including_eval(client):
    rows = {r["area"]: r for r in client.get("/logs/areas").json()}
    assert set(rows) == {"ingest", "retrieval", "agent", "api", "guards", "eval"}
    assert rows["agent"]["lines"] == 4 and rows["agent"]["last_entry"]["line"] == 3
    assert rows["api"]["lines"] == 0 and rows["api"]["last_entry"] is None


def test_entries_filter_and_paging(client):
    r = client.get("/logs/agent/entries", params={"level": "error"}).json()
    assert r["total"] == 1 and r["entries"][0]["line"] == 3
    r = client.get("/logs/agent/entries", params={"limit": 1, "offset": 1}).json()
    assert r["total"] == 3 and len(r["entries"]) == 1
    assert client.get("/logs/agent/entries", params={"level": "loud"}).status_code == 422
    assert client.get("/logs/agent/entries", params={"since": "yesterday"}).status_code == 422


def test_stats_and_range_validation(client):
    r = client.get("/logs/agent/stats", params={"range": "30d"}).json()
    assert r["range"] == "30d" and r["lines"] == 4 and "verdict" in r
    assert client.get("/logs/agent/stats", params={"range": "1y"}).status_code == 422


def test_raw_text_numbered_and_json(client):
    r = client.get("/logs/agent/raw", params={"from": 2, "to": 3})
    assert r.headers["content-type"].startswith("text/plain") and r.headers["x-total-lines"] == "4"
    assert r.text.splitlines()[0].startswith("2  ") and r.text.splitlines()[1].startswith("3  ")
    j = client.get("/logs/agent/raw", params={"format": "json", "from_time": "2026-10-25T11:06:00Z"}).json()
    assert j["from"] == 3 and j["lines"][0]["level"] == "ERROR"


def test_raw_capped_at_2000_lines(client, tmp_path):
    (tmp_path / "api.log").write_text("".join(f"2026-10-25T11:00:00.000Z INFO  [api] n={i}\n" for i in range(2500)), encoding="utf-8")
    r = client.get("/logs/api/raw", params={"from": 1, "to": 2500})
    assert len(r.text.splitlines()) == 2000


def test_file_download_is_whole_history(client):
    r = client.get("/logs/agent/file")
    assert "attachment" in r.headers["content-disposition"]
    assert r.text.startswith("2026-10-24T09:00:00.000Z") and r.text.count("\n") == 4
    assert client.get("/logs/api/file").status_code == 404


def test_unknown_area_is_404(client):
    for path in ("entries", "stats", "raw", "file"):
        assert client.get(f"/logs/secrets/{path}").status_code == 404
    assert client.get("/logs/..%2f..%2fetc/raw").status_code == 404


def test_entries_accepts_the_filter_language_and_old_params_together(client):
    body = client.get("/logs/agent/entries", params={"q": "level:error session:d"}).json()
    assert [e["line"] for e in body["entries"]] == [3]
    assert body["summary"]["total"] == 1 and body["summary"]["errors"] == 1
    both = client.get("/logs/agent/entries", params={"q": "ms>=10", "level": "error"}).json()
    assert both["total"] == 0  # q matches the ms=20 INFO entry only, level=error removes it
    assert client.get("/logs/agent/entries", params={"level": "error"}).json()["total"] == 1  # old params still work


def test_entries_summary_covers_all_matches_not_just_the_page(client):
    body = client.get("/logs/agent/entries", params={"q": "ms>0", "limit": 1}).json()
    assert len(body["entries"]) == 1 and body["summary"]["total"] == body["total"]


def test_bad_query_is_a_readable_400_with_position(client):
    for path in ("/logs/agent/entries", "/logs/search", "/logs/agent/stats"):
        res = client.get(path, params={"q": "level:error OR (ms>5"})
        assert res.status_code == 400 and "position" in res.json()["detail"], path


def test_fields_lists_names_counts_and_top_values(client):
    body = client.get("/logs/agent/fields", params={"range": "all"}).json()
    by = {f["name"]: f for f in body["fields"]}
    assert by["session"]["count"] == 2 and {v["value"] for v in by["session"]["values"]} == {"c", "d"}
    assert by["ms"]["numeric"] is True and by["error"]["numeric"] is False
    assert client.get("/logs/agent/fields", params={"range": "bogus"}).status_code == 422


def test_search_runs_across_areas_and_area_is_a_filter(client):
    body = client.get("/logs/search", params={"q": "session:d OR session:c"}).json()
    assert {e["area"] for e in body["entries"]} == {"agent"} and body["total"] == 2
    assert client.get("/logs/search", params={"q": "area:api"}).json()["total"] == 0
    assert client.get("/logs/search").json()["total"] == 3  # empty query: every entry of every area


def test_stats_follow_the_query(client):
    full = client.get("/logs/agent/stats").json()
    only = client.get("/logs/agent/stats", params={"q": "level:error"}).json()
    assert only["filtered"] is True and only["total"] <= full["total"] and only["counts"]["INFO"] == 0
