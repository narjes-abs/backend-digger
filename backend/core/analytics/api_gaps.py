"""API gaps: what people asked for that the knowledge base could not answer.

Three signals, all real:
- `suggest_missing_api` calls. The agent log line has no text, so the feature text comes from the retrieval-log search
  that tool made in the same instant (nearest earlier `search q=...` within 3 s, each line used once), and from the
  tool arguments stored in agent-answerer evaluation runs.
- retrieval searches that found nothing (zero hits in the best mode).
- evaluation questions with hit@k 0.
"""

from collections.abc import Collection
from datetime import datetime, timedelta
from typing import Any

from core.analytics._common import log_ref
from core.logs.reader import parse_time, search_hits, search_query
from core.timeutil import iso_ms as iso
from core.timewindow import Window, range_window

PAIR_WINDOW = timedelta(seconds=3)


def normalize(text: str) -> str:
    return " ".join(text.lower().split()).strip(" ?.!")


def _no_hits(message: str) -> bool:
    hits = search_hits(message)
    if hits is None:
        return False
    counts = [v for v in hits.values() if isinstance(v, int)]
    best = hits.get("hybrid", max(counts, default=1))
    return isinstance(best, int) and best == 0


def _inside(moment: datetime | None, w: Window) -> bool:
    return moment is not None and w.contains(moment)


def collect_requests(agent_entries: list[dict[str, Any]], retrieval_entries: list[dict[str, Any]],
                     eval_runs: list[dict[str, Any]], w: Window, eval_run_ids: Collection[str] = ()) -> list[dict[str, Any]]:
    """Every single request: {text, kind: suggested | no_match, origin, moment, log, run_id}.

    A search made by an evaluation run is not a request of a person (a test question like a greeting finds nothing
    by design); the run's own rows below say whether a question that needed documents found them.
    """
    searches = [(e["moment"], e) for e in retrieval_entries if e["text"] == "search" and search_query(e["message"]) is not None]
    used: set[int] = set()
    out: list[dict[str, Any]] = []
    for e in agent_entries:
        if e["text"] != "tool call" or e["fields"].get("tool") != "suggest_missing_api" or not _inside(e["moment"], w):
            continue
        for m, s in reversed(searches):
            if s["line"] in used or m > e["moment"]:
                continue
            if e["moment"] - m > PAIR_WINDOW:
                break
            used.add(s["line"])
            out.append({"text": search_query(s["message"]), "kind": "suggested", "origin": "agent", "moment": e["moment"],
                        "log": log_ref("agent", e["line"]), "run_id": None})
            break
    for m, s in searches:
        if s["line"] not in used and _inside(m, w) and _no_hits(s["message"]) and s["fields"].get("run_id") not in eval_run_ids:
            out.append({"text": search_query(s["message"]), "kind": "no_match", "origin": "retrieval", "moment": m,
                        "log": log_ref("retrieval", s["line"]), "run_id": None})
    for run in eval_runs:
        at = parse_time(run.get("started_at") or "")
        if not _inside(at, w):
            continue
        for row in run.get("rows") or []:
            for call in (row.get("tools") or {}).get("called") or []:
                args = call.get("args") or {}
                text = args.get("feature") or next((v for v in args.values() if isinstance(v, str)), None)
                if call.get("name") == "suggest_missing_api" and text:
                    out.append({"text": text, "kind": "suggested", "origin": "eval", "moment": at, "log": None, "run_id": run["run_id"]})
            if (row.get("metrics") or {}).get("hit_at_k") == 0 and row.get("question"):
                out.append({"text": row["question"], "kind": "no_match", "origin": "eval", "moment": at, "log": None, "run_id": run["run_id"]})
    return out


def gaps_report(agent_entries: list[dict[str, Any]], retrieval_entries: list[dict[str, Any]],
                eval_runs: list[dict[str, Any]], now: datetime, range_: str, eval_run_ids: Collection[str] = ()) -> dict[str, Any]:
    w = range_window(range_, now)
    groups: dict[str, dict[str, Any]] = {}
    for r in sorted(collect_requests(agent_entries, retrieval_entries, eval_runs, w, eval_run_ids), key=lambda r: r["moment"]):
        key = normalize(r["text"])
        if not key:
            continue
        g = groups.setdefault(key, {"api": key, "title": r["text"].strip(), "exists": False, "asked": 0, "kind": r["kind"],
                                    "origins": [], "first_asked": iso(r["moment"]), "last_asked": "", "log": None, "run_id": None})
        g["asked"] += 1
        g["title"] = r["text"].strip()
        g["last_asked"] = iso(r["moment"])
        if r["kind"] == "suggested":
            g["kind"] = "suggested"
        if r["origin"] not in g["origins"]:
            g["origins"].append(r["origin"])
        g["log"] = r["log"] or g["log"]
        g["run_id"] = r["run_id"] or g["run_id"]
    rows = sorted(groups.values(), key=lambda g: (-g["asked"], g["last_asked"], g["api"]))
    total = sum(g["asked"] for g in rows)
    suggested = sum(g["asked"] for g in rows if g["kind"] == "suggested")
    label = {"24h": "24 h", "7d": "7 days", "30d": "30 days"}[range_]
    top = rows[0] if rows else None
    if top:
        text = f"{total} request{'s' if total != 1 else ''} the knowledge base could not answer in {label}; top: '{top['title'][:70]}' x {top['asked']}"
    else:
        text = f"No unanswered requests in {label}"
    highlights = []
    if len(rows) > 1:
        highlights.append({"metric": "Asked", "best": f"most asked '{rows[0]['title'][:50]}' ({rows[0]['asked']})",
                           "worst": f"least asked '{rows[-1]['title'][:50]}' ({rows[-1]['asked']})"})
    module = "evaluation" if top and top["origins"] == ["eval"] else "ingest"  # a missing API is fixed by adding its source
    return {
        "range": range_,
        "briefing": {"text": text, "module": module, "log": top["log"] if top and top["log"] else log_ref("agent")},
        "rows": rows,
        "summary": {"requests": total, "distinct": len(rows), "suggested": suggested, "no_match": total - suggested,
                    "top": {"title": top["title"], "asked": top["asked"]} if top else None, "highlights": highlights},
    }
