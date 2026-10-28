"""Assembles the GET /analytics/overview and /analytics/reports/<tab> answers from the pure analytics functions.

Inputs are read-only: the log folder (core.logs.reader), the SQLite record store, the evaluation run store and the
feedback store (answers report and answer KPIs).
"""

from collections.abc import Iterable
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from core.analytics import answers, api_gaps, briefing, errors, freshness, usage
from core.analytics._common import (
    load_entries,
    log_ref,
    now_utc,
    to_int,
)
from core.ingest.catalog import list_sources
from core.logs.area_logger import AREAS
from core.logs.reader import parse_time
from core.timewindow import Window, check_range, range_window

TABS = ("usage", "freshness", "errors", "gaps", "answers")
STAGES = (("received", "Received"), ("loading", "Loading"), ("chunking", "Chunking"), ("embedding", "Embedding"),
          ("writing_vectors", "Vector store"), ("saving", "Saving"))
DAILY_DAYS = 14  # the Overview trend: one point per day


def _gap_runs(eval_store: Any, window: Window) -> list[dict[str, Any]]:
    """Finished evaluation runs that started inside the window (every one of them, however many)."""
    out = []
    for r in eval_store.list():
        at = parse_time(r.get("started_at") or "")
        if at is not None and window.contains(at) and r["status"] == "done":
            full = eval_store.get(r["run_id"])
            if full:
                out.append(full)
    return out


def _ms_text(ms: float | None) -> str:
    if ms is None:
        return "-"
    return f"{ms / 1000:.1f} s" if ms >= 1000 else f"{round(ms)} ms"


def _stage_strip(records: Any, run: dict[str, Any], ingest_entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    rows = records.query("ingest_stages", {"run_id": run["run_id"]})
    files = {r["file"] for r in rows}
    ms: dict[str, int] = {}
    for e in ingest_entries:
        f = e["fields"]
        if e["text"] == "stage done" and f.get("run_id") == run["run_id"] and f.get("stage"):
            ms[f["stage"]] = ms.get(f["stage"], 0) + to_int(f.get("ms"))
    out = []
    for stage_id, label in STAGES:
        mine = [r for r in rows if r["stage"] == stage_id]
        done = sum(r["status"] == "done" for r in mine)
        failed = sum(r["status"] == "failed" for r in mine)
        running = sum(r["status"] == "running" for r in mine)
        status = "failed" if failed else "running" if running else "done" if done else "waiting"
        item = {"id": stage_id, "label": label, "status": status,
                "detail": f"{done} of {len(files) or run.get('files') or 0} files" + (f", {failed} failed" if failed else "")}
        if stage_id in ms:
            item["ms"] = ms[stage_id]
        out.append(item)
    return out


def build_overview(records: Any, eval_store: Any, now: datetime | None = None, logs_dir: Path | None = None, *,
                   chat_model: str, stale_days: int, active_files: Iterable[str] = (),
                   feedback: Any = None) -> dict[str, Any]:
    """`feedback` (the feedback store) adds the answer KPIs (core.analytics.answers); without it they are left out."""
    now = now_utc(now)
    week_window, day_window = range_window("7d", now), range_window("24h", now)
    week_start = week_window.start
    agent = load_entries(("agent",), now - timedelta(days=DAILY_DAYS), None, logs_dir)["agent"]
    daily = usage.daily(agent, now, DAILY_DAYS, chat_model)
    week = usage.usage_report(agent, now, "7d", chat_model)
    day = usage.usage_report(agent, now, "24h", chat_model)
    docs = records.query("documents")
    sources = list_sources(records, active_files, now)
    fresh = freshness.freshness_report(sources, now, stale_days)
    all_logs = load_entries(AREAS, week_start, None, logs_dir)
    err7 = errors.errors_report(all_logs, records.query("ingest_errors"), now, "7d")
    retrieval = all_logs["retrieval"]
    runs = eval_store.list()
    gaps = api_gaps.gaps_report(agent, retrieval, _gap_runs(eval_store, week_window), now, "7d", {r["run_id"] for r in runs})
    ingest_all = load_entries(("ingest",), None, None, logs_dir)["ingest"]
    ingest_runs = records.query("ingest_runs", order_by="started_at DESC", limit=1)
    run = ingest_runs[0] if ingest_runs else None

    last24 = [e for e in all_logs["agent"] if e["level"] == "ERROR" and day_window.contains(e["moment"])]
    kinds = errors.error_counts(last24).most_common(1)
    done_runs = [r for r in runs if r["status"] == "done"]
    s = week["summary"]
    facts = {
        "stale_sources": [r["name"] for r in fresh["sources"] if r["stale"]], "stale_days": stale_days, "sources_total": fresh["summary"]["sources"],
        "last_run": {"run_id": run["run_id"], "files": run["files"], "failed": run["failed"]} if run else None,
        "failed_docs": sum(d["status"] == "failed" for d in docs),
        "eval_weakest": briefing.weakest_metric(done_runs[0]) if done_runs else None,
        "eval_last": done_runs[0]["label"] or done_runs[0]["run_id"] if done_runs else None,
        "agent_errors_24h": len(last24), "agent_top_error": kinds[0] if kinds else None,
        "agent_error_log": log_ref("agent", last24[-1]["line"]) if last24 else None,
        "top_gap": {"title": gaps["rows"][0]["title"], "asked": gaps["rows"][0]["asked"], "log": gaps["rows"][0]["log"]} if gaps["rows"] else None,
        "answers_with_source_pct": s["answers_with_source_pct"], "questions_24h": day["totals"]["questions"],
    }
    trend = lambda key: [p[key] or 0 for p in daily]
    pct_text = f"{s['answers_with_source_pct']:.1f}%" if s["answers_with_source_pct"] is not None else "-"
    ev = week["totals"]
    kpis = [
        {"id": "documents", "label": "Documents", "value": str(len(docs)), "raw": len(docs), "module": "ingest"},
        {"id": "chunks", "label": "Chunks", "value": f"{sum(d['chunks'] or 0 for d in docs):,}", "raw": sum(d["chunks"] or 0 for d in docs), "module": "vectors"},
        {"id": "sources", "label": "Sources", "value": str(len(sources)), "raw": len(sources), "module": "ingest",
         "hint": f"{len(facts['stale_sources'])} stale" if facts["stale_sources"] else None},
        {"id": "answers_with_source", "label": "Answers with a source", "value": pct_text, "raw": s["answers_with_source_pct"] or 0,
         "hint": f"{s['answers_with_source']} of {s['answers_looked_up']} lookups, 7 days", "trend": trend("with_source_pct"), "log": log_ref("agent"), "module": "reports"},
        {"id": "median_answer_ms", "label": "Median answer time", "value": _ms_text(s["median_answer_ms"]), "raw": s["median_answer_ms"] or 0,
         "hint": "7 days", "trend": trend("median_ms"), "log": log_ref("agent"), "module": "reports"},
        {"id": "cost_week", "label": "Cost this week", "value": f"${ev['cost']:.2f}", "raw": ev["cost"],
         "hint": f"chat only; {ev['eval_turns']} evaluation turns cost ${ev['eval_cost']:.2f}", "trend": trend("cost"), "log": log_ref("agent"), "module": "reports"},
    ]
    kpis = [{k: v for k, v in k_.items() if v is not None} for k_ in kpis]
    if feedback is not None:
        kpis += answers.overview_kpis(feedback, now)
    return {
        "current_slice": "S1",
        "briefing": briefing.build_briefing(facts, now),
        "kpis": kpis,
        "questions_per_day": [{"date": p["date"], "count": p["questions"]} for p in daily],
        "last_run": {"run_id": run["run_id"] if run else "", "started_at": run["started_at"] if run else "", "files": run["files"] if run else 0,
                     "failed": run["failed"] if run else 0, "stages": _stage_strip(records, run, ingest_all) if run else [],
                     "log": log_ref("ingest", run_id=run["run_id"] if run else None)},
        "errors_by_area": [{"area": a["area"], "errors": a["errors"], "warnings": a["warnings"]} for a in err7["by_area"]],
        "errors_log": err7["briefing"].get("log") or log_ref("agent"),
        "attention": briefing.build_attention(facts),
    }


def build_report(tab: str, range_: str, records: Any, eval_store: Any, now: datetime | None = None, logs_dir: Path | None = None, *,
                 chat_model: str, stale_days: int, active_files: Iterable[str] = (),
                 feedback: Any = None) -> dict[str, Any]:
    if tab not in TABS:
        raise ValueError(f"unknown report {tab!r}; expected one of {', '.join(TABS)}")
    check_range(range_)
    now = now_utc(now)
    w = range_window(range_, now)
    if tab == "freshness":
        return {"range": range_, **freshness.freshness_report(list_sources(records, active_files, now), now, stale_days)}
    if tab == "usage":
        agent = load_entries(("agent",), w.start, None, logs_dir)["agent"]
        return usage.usage_report(agent, now, range_, chat_model)
    if tab == "answers":
        if feedback is None:
            raise ValueError("the answers report needs the feedback store")
        return answers.answers_report(feedback, now, range_)
    if tab == "errors":
        return errors.errors_report(load_entries(AREAS, w.start, None, logs_dir), records.query("ingest_errors"), now, range_)
    logs = load_entries(("agent", "retrieval"), w.start, None, logs_dir)
    return api_gaps.gaps_report(logs["agent"], logs["retrieval"], _gap_runs(eval_store, w), now, range_,
                                {r["run_id"] for r in eval_store.list()})
