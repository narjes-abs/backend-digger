"""Analytics: pure aggregation functions over inline fixture logs, plus the /analytics endpoints."""

from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

from core.analytics import api_gaps, briefing, errors, freshness, usage
from core.analytics._common import load_entries
from core.logs.reader import search_hits, search_query

NOW = datetime(2026, 10, 25, 12, 30, tzinfo=UTC)

AGENT = [
    "2026-10-25T09:05:00.000Z INFO  [agent] tool call tool=search_knowledge_base ms=100 results=3 ok=True",
    "2026-10-25T09:05:01.000Z INFO  [agent] turn session=a1 tools=search_knowledge_base ms=1000 input_tokens=1000000 output_tokens=500000 results=3 status=ok",
    "2026-10-25T09:10:00.000Z INFO  [agent] tool call tool=suggest_missing_api ms=300 results=2 ok=True",
    "2026-10-25T09:10:01.000Z INFO  [agent] turn session=a2 tools=suggest_missing_api ms=3000 input_tokens=0 output_tokens=0 results=0 status=ok",
    "2026-10-25T10:00:00.000Z INFO  [agent] turn session=a3 tools=- ms=500 input_tokens=0 output_tokens=0 results=0 status=ok",
    '2026-10-25T10:10:00.000Z ERROR [agent] turn failed session=a4 error="GraphRecursionError: limit 16"',
    "2026-10-25T10:10:00.100Z WARN  [agent] turn session=a4 tools=- ms=9 input_tokens=0 output_tokens=0 results=0 status=error:GraphRecursionError",
    "2026-10-25T10:20:00.000Z WARN  [agent] turn session=a5 tools=- ms=0 input_tokens=0 output_tokens=0 results=0 status=blocked:empty",
    "2026-10-25T11:00:00.000Z INFO  [agent] turn session=eval-1-t01 tools=find_api ms=7 input_tokens=2000000 output_tokens=0 results=1 status=ok",
    "2026-10-20T11:00:00.000Z INFO  [agent] turn session=old tools=find_api ms=7 input_tokens=10 output_tokens=0 results=1 status=ok",
    "2026-09-01T11:00:00.000Z INFO  [agent] turn session=ancient tools=- ms=7 input_tokens=10 output_tokens=0 results=0 status=ok",
]


def _write(path, lines):
    path.write_text("".join(f"{x}\n" for x in lines), encoding="utf-8")


@pytest.fixture
def agent(tmp_path):
    (tmp_path / "agent.log").write_text("\n".join(AGENT) + "\n", encoding="utf-8")
    return load_entries(("agent",), None, None, tmp_path)["agent"]


def test_usage_counts_chat_questions_and_splits_eval(agent):
    r = usage.usage_report(agent, NOW, "24h", "openai/gpt-5-mini")
    t, s = r["totals"], r["summary"]
    assert t["questions"] == 4 - 0  # a1 a2 a3 a4 (blocked a5 and eval turn are not questions)
    assert (t["tokens_in"], t["tokens_out"]) == (1_000_000, 500_000)
    assert t["cost"] == pytest.approx(0.25 + 1.0)  # per million tokens
    assert t["eval_turns"] == 1 and t["eval_cost"] == pytest.approx(0.5)
    assert s["error_turns"] == 1 and s["blocked_turns"] == 1
    assert s["answers_with_source_pct"] == 50.0  # a1 sourced, a2 looked up without results; a3 used no tool
    assert s["median_answer_ms"] == 1000.0  # ok chat turns: 1000, 3000, 500
    assert sum(p["questions"] for p in r["points"]) == 4 and len(r["points"]) == 24
    assert r["briefing"]["text"].startswith("4 questions in 24 h")
    assert r["briefing"]["log"] == {"area": "agent", "line": 2}


def test_usage_tools_and_range(agent):
    r = usage.usage_report(agent, NOW, "7d", "openai/gpt-5-mini")
    by = {t["tool"]: t for t in r["tools"]}
    assert by["search_knowledge_base"]["count"] == 1 and by["suggest_missing_api"]["avg_ms"] == 300
    assert r["totals"]["questions"] == 5 and len(r["points"]) == 7  # the 20 Oct turn is inside 7 days, September is not
    assert r["summary"]["highlights"][0]["metric"] == "Questions per period"


def test_daily_has_one_point_per_day(agent):
    d = usage.daily(agent, NOW, 14, "openai/gpt-5-mini")
    assert len(d) == 14 and d[-1]["date"] == "2026-10-25" and d[-1]["questions"] == 4 and d[-1]["median_ms"] == 1000.0


def test_freshness_stale_rule_and_briefing():
    rows = [
        {"id": "old", "name": "Old docs", "last_indexed": "2026-10-10T00:00:00Z", "documents": 2, "chunks": 5},
        {"id": "new", "name": "New docs", "last_indexed": "2026-10-25T00:00:00Z", "documents": 1, "chunks": 3},
        {"id": "x", "name": "Undated", "last_indexed": None},
    ]
    r = freshness.freshness_report(rows, NOW, 7)
    assert [s["name"] for s in r["sources"]] == ["Old docs", "New docs"]
    assert [s["stale"] for s in r["sources"]] == [True, False] and r["summary"]["undated"] == 1
    assert r["briefing"]["text"] == "1 source stale (> 7 days): Old docs" and r["briefing"]["module"] == "ingest"
    assert "All 1 source" in freshness.freshness_report(rows[1:2], NOW, 7)["briefing"]["text"]
    assert freshness.freshness_report([], NOW, 7)["briefing"]["text"] == "No sources indexed yet"


def test_errors_by_area_code_and_no_double_count(tmp_path, agent):
    ingest = [
        '2026-10-25T08:00:00.000Z ERROR [ingest] file failed run_id=r1 file=b.json stage=loading code=parse_failed error="bad json"',
        "2026-10-25T08:00:01.000Z WARN  [ingest] flagged run_id=r1 file=c.md code=injection",
    ]
    (tmp_path / "ingest.log").write_text("\n".join(ingest) + "\n", encoding="utf-8")
    logs = load_entries(("agent", "ingest"), None, None, tmp_path)
    records = [{"run_id": "r1", "file": "b.json", "code": "parse_failed", "at": "2026-10-25T08:00:00+00:00"},  # already in the log
               {"run_id": "r0", "file": "z.json", "code": "parse_failed", "at": "2026-10-25T07:00:00+00:00"}]
    r = errors.errors_report(logs, records, NOW, "24h")
    area = {a["area"]: a for a in r["by_area"]}
    assert area["agent"] == {"area": "agent", "errors": 1, "warnings": 0}  # the WARN `turn` twin of a failed turn is skipped
    assert area["ingest"]["errors"] == 2 and area["ingest"]["warnings"] == 1
    codes = {(c["area"], c["code"]): c for c in r["by_code"]}
    assert codes[("agent", "GraphRecursionError")]["log"] == {"area": "agent", "line": 6}
    assert codes[("ingest", "parse_failed")]["count"] == 2 and codes[("ingest", "injection")]["level"] == "WARN"
    assert r["summary"]["errors"] == 3 and r["summary"]["worst_area"] == "ingest"
    assert sum(p["errors"] for p in r["points"]) == 3
    assert errors.errors_report({"agent": []}, [], NOW, "7d")["briefing"]["text"] == "No errors or warnings in 7 days"


def test_search_query_parses_python_repr():
    assert search_query("search q='refund to a card' modes=hybrid") == "refund to a card"
    assert search_query('search q="what\'s new" modes=hybrid') == "what's new"
    assert search_query("search modes=hybrid") is None


def test_search_hits_parses_the_counts_dict():
    assert search_hits("search q='x' hits={'hybrid': 0, 'vector': 2} ms=5") == {"hybrid": 0, "vector": 2}
    assert search_hits("search q='x' ms=5") is None
    assert search_hits("search hits={broken") is None


def test_api_gaps_pairs_tool_calls_with_searches_and_counts_eval(tmp_path):
    _write(tmp_path / "agent.log", [
        "2026-10-25T09:00:00.500Z INFO  [agent] tool call tool=suggest_missing_api ms=449 results=2 ok=True",
        "2026-10-25T09:05:00.500Z INFO  [agent] tool call tool=suggest_missing_api ms=449 results=2 ok=True",
        "2026-10-25T09:06:00.500Z INFO  [agent] tool call tool=suggest_missing_api ms=449 results=2 ok=True",  # no search near: skipped
    ])
    _write(tmp_path / "retrieval.log", [
        "2026-10-25T09:00:00.400Z INFO  [retrieval] search q='Refund to a saved card?' modes=hybrid hits={'hybrid': 8} overlap=1 ms={'hybrid': 5.0}",
        "2026-10-25T09:05:00.400Z INFO  [retrieval] search q='refund to a saved card' modes=hybrid hits={'hybrid': 8} overlap=1 ms={'hybrid': 5.0}",
        "2026-10-25T09:30:00.000Z INFO  [retrieval] search q='zzz qqq' modes=semantic,keyword,hybrid hits={'semantic': 4, 'keyword': 0, 'hybrid': 0} overlap=0 ms={'hybrid': 1.0}",
        "2026-10-25T09:31:00.000Z INFO  [retrieval] search q='fine' modes=hybrid hits={'hybrid': 3} overlap=0 ms={'hybrid': 1.0}",
    ])
    logs = load_entries(("agent", "retrieval"), None, None, tmp_path)
    runs = [{"run_id": "r1", "started_at": "2026-10-25T08:00:00+00:00", "status": "done", "rows": [
        {"question": "Where is X?", "metrics": {"hit_at_k": 0.0}, "tools": {"called": [
            {"name": "suggest_missing_api", "args": {"feature": "REFUND to a saved card"}}, {"name": "find_api", "args": {"query": "q"}}]}},
        {"question": "Fine one", "metrics": {"hit_at_k": 1.0}},
    ]}]
    r = api_gaps.gaps_report(logs["agent"], logs["retrieval"], runs, NOW, "24h")
    top = r["rows"][0]
    assert top["api"] == "refund to a saved card" and top["asked"] == 3 and top["kind"] == "suggested"
    assert sorted(top["origins"]) == ["agent", "eval"]
    kinds = {x["api"]: x["kind"] for x in r["rows"]}
    assert kinds["zzz qqq"] == "no_match" and kinds["where is x"] == "no_match" and "fine" not in kinds
    assert r["summary"] == {**r["summary"], "requests": 5, "distinct": 3, "suggested": 3, "no_match": 2}
    assert "5 requests" in r["briefing"]["text"] and r["briefing"]["log"]["area"] == "agent"
    assert api_gaps.gaps_report([], [], [], NOW, "24h")["briefing"]["text"].startswith("No unanswered")


def test_briefing_rules_order_and_fillers():
    facts = {"stale_sources": ["Docs", "Wiki"], "stale_days": 7, "sources_total": 3, "last_run": {"run_id": "r9", "failed": 3},
             "eval_weakest": {"run_id": "e1", "metric": "faithfulness", "value": 0.6, "status": "warn", "target": 0.8},
             "agent_errors_24h": 3, "agent_top_error": ("GraphRecursionError", 2), "top_gap": {"title": "refund", "asked": 4},
             "answers_with_source_pct": 70.0, "questions_24h": 5}
    b = briefing.build_briefing(facts, NOW)
    texts = [x["text"] for x in b["lines"]]
    assert len(texts) == 5 and texts[0] == "3 files failed in the last index run"  # bad first
    assert "2 sources stale (> 7 days): Docs, Wiki" in texts and "Faithfulness 0.60 in the last run, below 0.8" in texts
    assert "3 agent errors in 24 h, 2 x GraphRecursionError" in texts
    assert all(x.get("module") for x in b["lines"])
    quiet = briefing.build_briefing({"stale_days": 7, "sources_total": 2, "questions_24h": 0}, NOW)
    assert 3 <= len(quiet["lines"]) <= 5 and briefing.build_attention({"stale_days": 7}) == []


def test_weakest_metric_uses_run_status():
    run = {"run_id": "e1", "label": "x", "summary": {"retrieval": {"mrr": 0.9}, "ragas": {"faithfulness": 0.7, "answer_relevancy": 0.5},
                                                      "status": {"mrr": "good", "faithfulness": "warn", "answer_relevancy": "bad"}}}
    w = briefing.weakest_metric(run)
    assert w["metric"] == "answer_relevancy" and w["status"] == "bad" and w["target"] == 0.8
    assert briefing.weakest_metric({"run_id": "z", "summary": {"status": {"mrr": "good"}}}) is None
    assert briefing.weakest_metric(None) is None


@pytest.fixture
def client(tmp_path, monkeypatch):
    for k, v in {"LOGS_DIR": tmp_path, "DATA_DIR": tmp_path, "DB_DIR": tmp_path / "db"}.items():
        monkeypatch.setenv(k, str(v))
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    now = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    (tmp_path / "agent.log").write_text(
        f"{now} INFO  [agent] turn session=a1 tools=find_api ms=40 input_tokens=100 output_tokens=10 results=2 status=ok\n", encoding="utf-8")
    from api.app import create_app

    with TestClient(create_app(), raise_server_exceptions=False) as c:
        c.app.state.records.upsert("documents", {"doc_id": "d1", "source": "a.md", "type": "md", "size": 1, "sha256": "x", "status": "indexed",
                                                  "chunks": 4, "last_run_id": None, "indexed_at": now, "error_code": None})
        yield c


def test_overview_endpoint_shape(client):
    o = client.get("/analytics/overview").json()
    assert [k["id"] for k in o["kpis"]] == ["documents", "chunks", "sources", "answers_with_source", "median_answer_ms", "cost_week",
                                            "first_try_pass", "retried", "partial", "thumbs_up"]
    assert o["kpis"][-1]["value"] == "-" and "compare" not in o["kpis"][-1]  # no answers or ratings yet
    assert o["kpis"][0]["value"] == "1" and o["kpis"][1]["raw"] == 4
    assert len(o["questions_per_day"]) == 14 and o["questions_per_day"][-1]["count"] == 1
    assert 3 <= len(o["briefing"]["lines"]) <= 5 and o["last_run"]["stages"] == []
    assert {a["area"] for a in o["errors_by_area"]} == {"ingest", "retrieval", "agent", "api", "guards", "eval"}


@pytest.mark.parametrize("tab", ["usage", "freshness", "errors", "gaps"])
def test_report_endpoints(client, tab):
    r = client.get(f"/analytics/reports/{tab}", params={"range": "30d"})
    assert r.status_code == 200 and r.json()["briefing"]["text"]


def test_report_rejects_unknown_tab_and_range(client):
    assert client.get("/analytics/reports/quality").status_code == 404
    assert client.get("/analytics/reports/usage", params={"range": "1y"}).status_code == 422
