"""Briefing and needs-attention list: plain rules over a dict of facts, no LLM. Every line says where to go next."""

from datetime import datetime
from typing import Any

from core.analytics._common import log_ref
from core.eval.compare import THRESHOLDS
from core.timeutil import iso_ms as iso

MAX_LINES = 5
MIN_LINES = 3
_SEVERITY = {"bad": 0, "warn": 1, "info": 2}


def weakest_metric(run: dict[str, Any] | None) -> dict[str, Any] | None:
    """The worst-rated metric of a finished evaluation run (status from the run summary): bad before warn, lowest first."""
    summary = (run or {}).get("summary") or {}
    status = summary.get("status") or {}
    values = {name: v for group in ("retrieval", "ragas", "tools") for name, v in (summary.get(group) or {}).items() if isinstance(v, (int, float))}
    bad = [(0 if st == "bad" else 1, values[name], name) for name, st in status.items() if st in ("bad", "warn") and name in values]
    if not bad:
        return None
    rank, value, name = min(bad)
    return {"run_id": run["run_id"], "label": run.get("label"), "metric": name, "value": value,
            "status": "bad" if rank == 0 else "warn", "target": THRESHOLDS.get(name, (None,))[0]}


def candidates(f: dict[str, Any]) -> list[dict[str, Any]]:
    """All findings as {id, severity, text, module, log}, unsorted. `f` holds the facts gathered by the caller."""
    out: list[dict[str, Any]] = []

    def add(id_: str, severity: str, text: str, module: str, log: dict[str, Any] | None = None) -> None:
        out.append({"id": id_, "severity": severity, "text": text, "module": module, **({"log": log} if log else {})})

    stale = f.get("stale_sources") or []
    if stale:
        names = ", ".join(stale[:3]) + (f" and {len(stale) - 3} more" if len(stale) > 3 else "")
        add("stale-sources", "warn", f"{len(stale)} source{'s' if len(stale) != 1 else ''} stale (> {f['stale_days']} days): {names}",
            "ingest", log_ref("ingest"))
    run = f.get("last_run")
    if run and run.get("failed"):
        n = run["failed"]
        add("run-failed", "bad", f"{n} file{'s' if n != 1 else ''} failed in the last index run", "ingest",
            log_ref("ingest", run_id=run.get("run_id")))
    elif f.get("failed_docs"):
        n = f["failed_docs"]
        add("docs-failed", "bad", f"{n} document{'s' if n != 1 else ''} in a failed state", "ingest", log_ref("ingest"))
    weak = f.get("eval_weakest")
    if weak:
        name = weak["metric"].replace("_", " ").capitalize()
        target = f", below {weak['target']}" if weak.get("target") is not None else ""
        add("eval-metric", weak["status"], f"{name} {weak['value']:.2f} in the last run{target}", "evaluation")
    errs = f.get("agent_errors_24h", 0)
    if errs:
        top = f.get("agent_top_error")
        extra = f", {top[1]} x {top[0]}" if top else ""
        add("agent-errors", "bad", f"{errs} agent error{'s' if errs != 1 else ''} in 24 h{extra}", "logs", f.get("agent_error_log") or log_ref("agent"))
    gap = f.get("top_gap")
    if gap:
        add("api-gap", "warn", f"Most asked missing API: '{gap['title'][:70]}' (asked {gap['asked']} x)", "reports", gap.get("log") or log_ref("agent"))
    pct_src = f.get("answers_with_source_pct")
    if pct_src is not None and pct_src < 80:
        add("low-source", "warn", f"Only {pct_src:.0f}% of answers had a source in 7 days", "reports", log_ref("agent"))
    return out


def _fillers(f: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    q = f.get("questions_24h", 0)
    pct_src = f.get("answers_with_source_pct")
    out.append({"id": "activity", "severity": "info", "module": "reports", "log": log_ref("agent"),
                "text": f"{q} question{'s' if q != 1 else ''} in the last 24 h" + (f", {pct_src:.0f}% of answers with a source (7 days)" if pct_src is not None else "")})
    if not f.get("stale_sources") and f.get("sources_total"):
        out.append({"id": "fresh", "severity": "info", "module": "ingest", "log": log_ref("ingest"),
                    "text": f"All {f['sources_total']} source{'s' if f['sources_total'] != 1 else ''} indexed within {f['stale_days']} days"})
    if not f.get("agent_errors_24h"):
        out.append({"id": "no-errors", "severity": "info", "module": "logs", "text": "No agent errors in the last 24 h"})
    if f.get("eval_weakest") is None and f.get("eval_last"):
        out.append({"id": "eval-ok", "severity": "info", "module": "evaluation", "text": f"Last evaluation run '{f['eval_last']}' has no metric below target"})
    if not f.get("top_gap"):
        out.append({"id": "no-gaps", "severity": "info", "module": "reports", "text": "No unanswered API requests in 7 days"})
    return out


def build_briefing(f: dict[str, Any], now: datetime) -> dict[str, Any]:
    found = sorted(candidates(f), key=lambda c: _SEVERITY[c["severity"]])[:MAX_LINES]
    for filler in _fillers(f):
        if len(found) >= MIN_LINES:
            break
        found.append(filler)
    return {"generated_at": iso(now), "lines": [{k: c[k] for k in ("text", "module", "log") if k in c} for c in found]}


def build_attention(f: dict[str, Any]) -> list[dict[str, Any]]:
    return sorted(candidates(f), key=lambda c: _SEVERITY[c["severity"]])
