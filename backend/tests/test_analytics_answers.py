"""Answers report and answer KPIs (feedback store, not logs), and GET /feedback."""

import json
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from core.analytics import answers
from core.storage.feedback_store import FeedbackStore
from core.timeutil import iso_ms as iso

NOW = datetime(2026, 10, 25, 12, 30, tzinfo=UTC)


def _answer(store, mid, at, status, reasons=(), ms=0, session="s", items=("POST /v2/checkout",), headline="H"):
    store.save_answer(mid, session, f"question {mid}", {"headline": headline, "items": [{"api_key": k} for k in items]},
                      headline, [], {"status": status, "attempts": 2 if status == "retried" else 1,
                                     "reasons": list(reasons), "ms": ms})
    _set_time(store, "answers", "message_id", mid, at)


def _rate(store, mid, at, rating, comment=None):
    fid = store.add_feedback(mid, "s", rating, comment)
    _set_time(store, "feedback", "id", fid, at)


def _set_time(store, table, key, value, at):
    conn = store._conn()
    with conn:
        conn.execute(f"UPDATE {table} SET created_at=? WHERE {key}=?", (iso(at), value))
    conn.close()


@pytest.fixture
def store(tmp_path):
    s = FeedbackStore(tmp_path / "feedback.sqlite")
    day = timedelta(days=1)
    # this week: 2 pass, 1 retried (unknown_api, 3000 ms), 1 partial (weak_results, retry_timeout), 1 skipped
    _answer(s, "a1", NOW - timedelta(hours=1), "pass")
    _answer(s, "a2", NOW - day, "pass")
    _answer(s, "a3", NOW - 2 * day, "retried", ["unknown_api"], ms=3000)
    _answer(s, "a4", NOW - 2 * day, "partial", ["weak_results", "retry_timeout"], ms=9000, items=())
    _answer(s, "a5", NOW - 3 * day, "skipped", ["no_structured_answer"])
    _answer(s, "e1", NOW - day, "partial", ["unknown_api"], session="eval-run-t1")  # evaluation: left out
    # the week before: 1 pass, 1 partial
    _answer(s, "p1", NOW - 8 * day, "pass")
    _answer(s, "p2", NOW - 9 * day, "partial", ["file_name"])
    _rate(s, "a1", NOW - timedelta(minutes=30), "up")
    _rate(s, "a3", NOW - day, "down", "wrong API")
    _rate(s, "a2", NOW - timedelta(hours=2), "up")
    _rate(s, "unknown", NOW - timedelta(hours=3), "down")
    _rate(s, "p1", NOW - 8 * day, "up")
    return s


def test_answers_report_totals_rates_and_previous(store):
    r = answers.answers_report(store, NOW, "7d")
    assert r["totals"] == {"turns": 5, "checked": 4, "pass_first": 2, "retried": 1, "partial": 1, "skipped": 1,
                           "thumbs_up": 2, "thumbs_down": 2, "avg_extra_ms": 3000}
    assert r["rates"] == {"pass_first_pct": 50.0, "retried_pct": 25.0, "partial_pct": 25.0, "thumbs_up_pct": 50.0}
    assert r["previous"]["turns"] == 2 and r["previous"]["checked"] == 2 and r["previous"]["thumbs_up"] == 1
    assert r["previous_rates"]["pass_first_pct"] == 50.0 and r["previous_rates"]["thumbs_up_pct"] == 100.0
    assert len(r["points"]) == 7 and sum(p["turns"] for p in r["points"]) == 5
    assert r["points"][-1]["label"] == "10-25" and r["points"][-1]["pass_first"] == 1
    assert r["briefing"]["text"].startswith("4 checked answers in 7 days: 50% passed first try")


def test_answers_report_reasons_and_feedback_rows(store):
    r = answers.answers_report(store, NOW, "7d")
    by = {x["reason"]: x for x in r["reasons"]}
    assert set(by) == {"unknown_api", "weak_results", "retry_timeout", "no_structured_answer"}
    assert by["unknown_api"]["phase"] == "generation" and by["weak_results"]["phase"] == "retrieval"
    assert by["retry_timeout"]["phase"] == "other" and by["unknown_api"]["count"] == 1
    assert by["unknown_api"]["log"]["area"] == "agent" and by["unknown_api"]["log"]["from"] < by["unknown_api"]["log"]["to"]
    fb = r["feedback"]
    assert [f["rating"] for f in fb] == ["down", "down", "up", "up"]  # thumbs-down first, each newest first
    assert [f["message_id"] for f in fb] == ["unknown", "a3", "a1", "a2"]
    a3 = fb[1]
    assert a3["comment"] == "wrong API" and a3["question"] == "question a3" and a3["headline"] == "H"
    assert a3["check_status"] == "retried" and a3["reasons"] == ["unknown_api"] and a3["apis"] == ["POST /v2/checkout"]
    assert fb[0]["question"] == "" and fb[0]["apis"] == [] and "comment" not in fb[0]


def test_answers_report_empty(tmp_path):
    r = answers.answers_report(FeedbackStore(tmp_path / "f.sqlite"), NOW, "24h")
    assert r["totals"]["turns"] == 0 and r["rates"]["pass_first_pct"] == 0.0 and len(r["points"]) == 24
    assert r["reasons"] == [] and r["feedback"] == [] and r["briefing"]["text"] == "No checked answers in 24 h"


def test_overview_kpis_compare_with_the_week_before(store):
    k = {x["id"]: x for x in answers.overview_kpis(store, NOW)}
    assert list(k) == ["first_try_pass", "retried", "partial", "thumbs_up"]
    assert k["first_try_pass"]["value"] == "50.0%" and k["first_try_pass"]["raw"] == 50.0
    assert k["first_try_pass"]["compare"] == {"prev": 50.0, "better": "higher", "unit": "pp"}
    assert k["retried"]["compare"] == {"prev": 0.0, "better": "lower", "unit": "pp"}
    assert k["partial"]["raw"] == 25.0 and k["partial"]["compare"]["prev"] == 50.0
    assert k["thumbs_up"]["hint"] == "4 ratings" and k["thumbs_up"]["compare"]["prev"] == 100.0
    assert all(x["module"] == "reports" and x["log"] == {"area": "agent"} for x in k.values())
    empty = answers.overview_kpis(store, NOW + timedelta(days=60))
    assert all(x["value"] == "-" and x["raw"] == 0 and "compare" not in x for x in empty)


def test_feedback_list_filters_by_rating(store):
    rows = answers.feedback_list(store, "down")
    assert [r["message_id"] for r in rows] == ["unknown", "a3"]
    assert len(answers.feedback_list(store, None, limit=2)) == 2


@pytest.fixture
def client(tmp_path, monkeypatch):
    for k, v in {"LOGS_DIR": tmp_path, "DATA_DIR": tmp_path, "DB_DIR": tmp_path / "db"}.items():
        monkeypatch.setenv(k, str(v))
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    from api.app import create_app

    with TestClient(create_app(), raise_server_exceptions=False) as c:
        assert c.app.state.feedback.path == tmp_path / "db" / "feedback.sqlite"  # the test's db_dir, never data/
        yield c


def test_answers_tab_and_feedback_endpoints(client):
    store = client.app.state.feedback
    now = datetime.now(UTC)
    _answer(store, "m1", now, "retried", ["unknown_api"], ms=1200)
    assert client.post("/feedback", json={"session_id": "s", "message_id": "m1", "rating": "down", "comment": "no"}).json() == {"ok": True}
    client.post("/feedback", json={"session_id": "s", "message_id": "m1", "rating": "up"})
    r = client.get("/analytics/reports/answers", params={"range": "24h"})
    assert r.status_code == 200
    body = r.json()
    assert body["range"] == "24h" and body["totals"]["retried"] == 1 and body["totals"]["avg_extra_ms"] == 1200
    assert body["rates"]["retried_pct"] == 100.0 and body["reasons"][0]["reason"] == "unknown_api"
    assert [f["rating"] for f in body["feedback"]] == ["down", "up"]
    rows = client.get("/feedback", params={"rating": "down", "limit": 50}).json()["rows"]
    assert len(rows) == 1 and rows[0]["comment"] == "no" and rows[0]["apis"] == ["POST /v2/checkout"]
    assert len(client.get("/feedback").json()["rows"]) == 2
    assert client.get("/feedback", params={"rating": "meh"}).status_code == 422
    kpis = {k["id"]: k for k in client.get("/analytics/overview").json()["kpis"]}
    assert kpis["retried"]["value"] == "100.0%" and kpis["thumbs_up"]["hint"] == "1 rating"  # m1 rated twice: its latest rating (up) counts
    assert json.loads(store.answer("m1")["answer_json"])["headline"] == "H"


def test_feedback_list_puts_thumbs_down_first_and_skips_eval_before_the_limit(tmp_path):
    s = FeedbackStore(tmp_path / "f.sqlite")
    for i, (rating, session) in enumerate([("up", "s"), ("down", "s"), ("up", "s"), ("down", "eval-r-t1"),
                                           ("down", "eval-r-t2")]):
        fid = s.add_feedback(f"m{i}", session, rating)
        _set_time(s, "feedback", "id", fid, NOW - timedelta(minutes=i))  # m0 newest
    rows = answers.feedback_list(s, None, limit=3)
    assert [r["message_id"] for r in rows] == ["m1", "m0", "m2"]  # 3 chat rows despite 2 newer-than-limit eval ones
    assert [r["message_id"] for r in answers.feedback_list(s, "down")] == ["m1"]


def test_a_message_rated_twice_counts_once_with_its_latest_rating(tmp_path):
    s = FeedbackStore(tmp_path / "f.sqlite")
    _answer(s, "a1", NOW - timedelta(hours=2), "pass")
    _rate(s, "a1", NOW - timedelta(hours=1), "down")
    _rate(s, "a1", NOW - timedelta(minutes=10), "up")  # changed their mind
    _rate(s, "a2", NOW - timedelta(minutes=5), "down")
    t = answers.answers_report(s, NOW, "7d")["totals"]
    assert (t["thumbs_up"], t["thumbs_down"]) == (1, 1)
    k = {x["id"]: x for x in answers.overview_kpis(s, NOW)}
    assert k["thumbs_up"]["raw"] == 50.0 and k["thumbs_up"]["hint"] == "2 ratings"
    _rate(s, "a3", NOW - timedelta(days=8), "up")  # previous week: one rating
    s2 = FeedbackStore(tmp_path / "g.sqlite")
    _rate(s2, "b1", NOW - timedelta(minutes=1), "up")
    assert {x["id"]: x for x in answers.overview_kpis(s2, NOW)}["thumbs_up"]["hint"] == "1 rating"
