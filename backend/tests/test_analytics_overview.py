"""Overview and report assembly (core.analytics.overview), pinned over fixed logs and fake stores: the 24 h / 7 d / 14 d
windows, the briefing facts and the per-tab report windows."""

from datetime import UTC, datetime

import pytest

from core.analytics import briefing, freshness
from core.analytics.overview import build_overview, build_report

NOW = datetime(2026, 10, 25, 12, 30, tzinfo=UTC)

AGENT = [
    "2026-10-25T12:00:00.000Z INFO  [agent] turn session=a1 tools=find_api ms=100 input_tokens=0 output_tokens=0 results=1 status=ok",
    '2026-10-25T11:00:00.000Z ERROR [agent] turn failed session=a2 error="Boom: inside 24 h"',
    '2026-10-24T12:29:59.000Z ERROR [agent] turn failed session=a3 error="Boom: just inside 24 h"',
    '2026-10-24T12:29:00.000Z ERROR [agent] turn failed session=a4 error="Boom: just outside 24 h"',
    "2026-10-19T12:31:00.000Z INFO  [agent] turn session=a5 tools=- ms=5 input_tokens=0 output_tokens=0 results=0 status=ok",
    "2026-10-18T12:00:00.000Z INFO  [agent] turn session=a6 tools=- ms=5 input_tokens=0 output_tokens=0 results=0 status=ok",
    "2026-10-12T12:00:00.000Z INFO  [agent] turn session=a7 tools=- ms=5 input_tokens=0 output_tokens=0 results=0 status=ok",
    "2026-10-11T12:00:00.000Z INFO  [agent] turn session=a8 tools=- ms=5 input_tokens=0 output_tokens=0 results=0 status=ok",
]


class _Records:
    def __init__(self, **tables):
        self.tables = tables

    def query(self, table, where=None, order_by=None, limit=None):
        return list(self.tables.get(table, []))


class _EvalStore:
    def __init__(self, runs=()):
        self.runs = {r["run_id"]: r for r in runs}

    def list(self):
        return list(self.runs.values())

    def get(self, run_id):
        return self.runs.get(run_id)


@pytest.fixture
def logs(tmp_path):
    (tmp_path / "agent.log").write_text("\n".join(AGENT) + "\n", encoding="utf-8")
    return tmp_path


def _overview(logs, records=None, eval_store=None, **kw):
    return build_overview(records or _Records(), eval_store or _EvalStore(), NOW, logs, chat_model="openai/gpt-5-mini", stale_days=7, **kw)


def test_overview_windows_over_fixed_logs(logs):
    o = _overview(logs)
    days = o["questions_per_day"]
    assert len(days) == 14 and days[0]["date"] == "2026-10-12" and days[-1]["date"] == "2026-10-25"
    by_date = {d["date"]: d["count"] for d in days}
    assert by_date["2026-10-25"] == 1 and by_date["2026-10-24"] == 0 and by_date["2026-10-19"] == 1 and by_date["2026-10-12"] == 1
    assert "2026-10-11" not in by_date  # 14 day window starts 12 Oct
    kpi = {k["id"]: k for k in o["kpis"]}
    assert kpi["answers_with_source"]["hint"] == "1 of 1 lookups, 7 days"
    agent_errors = {a["area"]: a for a in o["errors_by_area"]}["agent"]
    assert agent_errors["errors"] == 3  # the 7 d window holds all three failed turns
    texts = [x["text"] for x in o["briefing"]["lines"]]
    assert texts[0] == "1 agent error in 24 h, 1 x Boom" and len(texts) >= 3  # 24 h edge: now - 24 h is 12:30 on 24 Oct, 12:29:59 is out
    assert o["last_run"] == {"run_id": "", "started_at": "", "files": 0, "failed": 0, "stages": [], "log": {"area": "ingest"}}


def test_overview_gap_runs_only_count_finished_runs_inside_the_week(logs):
    runs = [
        {"run_id": "new", "status": "done", "started_at": "2026-10-20T00:00:00Z", "label": "new run", "summary": {}, "rows": [
            {"question": "refund api?", "metrics": {"hit_at_k": 0}}]},
        {"run_id": "old", "status": "done", "started_at": "2026-10-10T00:00:00Z", "label": "old", "summary": {}, "rows": [
            {"question": "old question", "metrics": {"hit_at_k": 0}}]},
        {"run_id": "run", "status": "running", "started_at": "2026-10-24T00:00:00Z", "label": "r", "summary": {}, "rows": [
            {"question": "unfinished", "metrics": {"hit_at_k": 0}}]},
    ]
    o = _overview(logs, eval_store=_EvalStore(runs))
    assert [x["text"] for x in o["attention"] if x["id"] == "api-gap"] == ["Most asked missing API: 'refund api?' (asked 1 x)"]
    assert any(x["text"] == "No unanswered API requests in 7 days" for x in _overview(logs)["briefing"]["lines"])


@pytest.mark.parametrize("tab", ["usage", "freshness", "errors", "gaps"])
@pytest.mark.parametrize("range_", ["24h", "7d", "30d"])
def test_build_report_ranges(logs, tab, range_):
    r = build_report(tab, range_, _Records(), _EvalStore(), NOW, logs, chat_model="m", stale_days=7)
    assert r["briefing"]["text"]
    if tab in ("usage", "errors"):
        assert len(r["points"]) == {"24h": 24, "7d": 7, "30d": 30}[range_]
        assert r["points"][-1]["t"].startswith("2026-10-25T12" if range_ == "24h" else "2026-10-25T00")


def test_build_report_usage_window_edges(logs):
    day = build_report("usage", "24h", _Records(), _EvalStore(), NOW, logs, chat_model="m", stale_days=7)
    assert day["totals"]["questions"] == 1  # the hour grid starts at 13:00 yesterday; only a1 is a counted question
    week = build_report("usage", "7d", _Records(), _EvalStore(), NOW, logs, chat_model="m", stale_days=7)
    assert week["points"][0]["date"] == "2026-10-19"


def test_build_report_rejects_bad_input(logs):
    with pytest.raises(ValueError, match="unknown report"):
        build_report("quality", "7d", _Records(), _EvalStore(), NOW, logs, chat_model="m", stale_days=7)
    with pytest.raises(ValueError, match="unknown range"):
        build_report("usage", "1y", _Records(), _EvalStore(), NOW, logs, chat_model="m", stale_days=7)
    with pytest.raises(ValueError, match="feedback store"):
        build_report("answers", "7d", _Records(), _EvalStore(), NOW, logs, chat_model="m", stale_days=7)


def test_freshness_edges():
    rows = [
        {"id": "future", "name": "Future", "last_indexed": "2026-10-26T00:00:00Z"},
        {"id": "naive", "name": "Naive", "last_indexed": "2026-10-18T12:30:00"},
        {"id": "bad", "name": "Bad", "last_indexed": "not a time"},
        {"id": "edge", "name": "Edge", "last_indexed": "2026-10-18T12:30:00+00:00"},
    ]
    r = freshness.freshness_report(rows, NOW, 7)
    by = {s["source_id"]: s for s in r["sources"]}
    assert by["future"]["age_days"] == 0.0 and by["future"]["stale"] is False  # clock skew clamps to zero
    assert by["naive"]["age_days"] == 7.0 and by["naive"]["stale"] is False  # exactly stale_days is not stale
    assert r["summary"]["undated"] == 1 and r["summary"]["sources"] == 3
    assert r["summary"]["oldest"]["age_days"] == 7.0 and r["summary"]["freshest"]["source_id"] == "future"
    assert r["summary"]["highlights"][0]["best"].startswith("freshest Future")


def test_briefing_caps_and_pads():
    many = {"stale_sources": ["a", "b", "c", "d", "e"], "stale_days": 7, "last_run": {"run_id": "r", "failed": 1}, "failed_docs": 2,
            "eval_weakest": {"metric": "mrr", "value": 0.5, "status": "bad", "target": None}, "agent_errors_24h": 1,
            "agent_top_error": ("E", 1), "top_gap": {"title": "t", "asked": 1}, "answers_with_source_pct": 10.0}
    b = briefing.build_briefing(many, NOW)
    assert len(b["lines"]) == briefing.MAX_LINES and b["generated_at"] == "2026-10-25T12:30:00.000Z"
    assert "5 sources stale (> 7 days): a, b, c and 2 more" in [x["text"] for x in briefing.build_attention(many)]
    assert [x["id"] for x in briefing.build_attention(many)].count("docs-failed") == 0  # a failed run wins over failed docs
    assert briefing.build_briefing({"stale_days": 7, "questions_24h": 1}, NOW)["lines"][0]["text"] == "1 question in the last 24 h"


def test_gap_runs_filter_by_window_not_by_the_newest_ten(logs):
    runs = [{"run_id": f"r{i:02d}", "status": "done", "started_at": f"2026-10-{20 + i % 5:02d}T00:00:00Z", "label": "x", "summary": {},
             "rows": [{"question": f"question {i}", "metrics": {"hit_at_k": 0}}]} for i in range(14)]
    r = build_report("gaps", "30d", _Records(), _EvalStore(runs), NOW, logs, chat_model="m", stale_days=7)
    assert r["summary"]["requests"] == 14


def test_overview_week_cost_and_gaps_use_the_report_window(logs):
    run_in = {"run_id": "in", "status": "done", "started_at": "2026-10-19T00:00:00Z", "label": "x", "summary": {}, "rows": [
        {"question": "in the window", "metrics": {"hit_at_k": 0}}]}
    run_out = {"run_id": "out", "status": "done", "started_at": "2026-10-18T23:59:00Z", "label": "x", "summary": {}, "rows": [
        {"question": "before the window", "metrics": {"hit_at_k": 0}}]}
    o = _overview(logs, eval_store=_EvalStore([run_in, run_out]))
    assert [x["text"] for x in o["attention"] if x["id"] == "api-gap"] == ["Most asked missing API: 'in the window' (asked 1 x)"]
    week = build_report("gaps", "7d", _Records(), _EvalStore([run_in, run_out]), NOW, logs, chat_model="m", stale_days=7)
    assert week["summary"]["requests"] == 1


def test_eval_run_searches_are_not_people_asking_for_a_missing_api(tmp_path):
    (tmp_path / "agent.log").write_text("", encoding="utf-8")
    (tmp_path / "retrieval.log").write_text(
        "2026-10-25T10:00:00.000Z INFO  [retrieval] search q='Hello!' modes=hybrid hits={'hybrid': 0} overlap=0 run_id=eval-1\n"
        "2026-10-25T10:01:00.000Z INFO  [retrieval] search q='refund to a card' modes=hybrid hits={'hybrid': 0} overlap=0 run_id=chat-9\n",
        encoding="utf-8")
    greeting = {"run_id": "eval-1", "status": "done", "started_at": "2026-10-25T09:59:00Z", "label": "x", "summary": {}, "rows": [
        {"question": "Hello!", "metrics": {"hit_at_k": None}, "tools": {"called": [], "expected": []}}]}
    r = build_report("gaps", "7d", _Records(), _EvalStore([greeting]), NOW, tmp_path, chat_model="m", stale_days=7)
    assert [g["api"] for g in r["rows"]] == ["refund to a card"]
