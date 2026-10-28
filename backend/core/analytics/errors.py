"""Errors and warnings by area and code, from all logs plus the ingest error records."""

from collections import Counter
from datetime import datetime
from typing import Any

from core.analytics._common import (
    bucket_index,
    bucket_label,
    bucket_starts,
    log_ref,
    window,
)
from core.logs.area_logger import AREAS
from core.logs.reader import parse_time, run_fields
from core.timeutil import iso_ms as iso


def error_code(e: dict[str, Any]) -> str:
    """What went wrong, short: code=, else the exception class of error="Cls: ..", else the message text (+ tool name)."""
    f = e["fields"]
    if f.get("code"):
        return f["code"][:80]
    if f.get("error"):
        return f["error"].split(":", 1)[0].strip()[:80]
    return f"{e['text']} ({f['tool']})"[:80] if f.get("tool") else e["text"][:80]


def _skipped(e: dict[str, Any]) -> bool:
    """A failed or blocked turn writes a second WARN `turn` line; its cause is already counted (turn failed / guards)."""
    return e["area"] == "agent" and e["text"] == "turn"


def errors_report(entries_by_area: dict[str, list[dict[str, Any]]], ingest_errors: list[dict[str, Any]], now: datetime,
                  range_: str) -> dict[str, Any]:
    w = window(range_, now)
    by_area = {a: {"area": a, "errors": 0, "warnings": 0} for a in AREAS}
    codes: dict[tuple[str, str], dict[str, Any]] = {}
    points = [{"t": iso(s), "label": bucket_label(s, w["hourly"]), "errors": 0, "warnings": 0} for s in bucket_starts(w)]
    logged_ingest = set()

    def add(area: str, level: str, code: str, moment: datetime, line: int | None, run: dict[str, str] | None = None) -> None:
        if level not in ("ERROR", "WARN"):
            return
        key = "errors" if level == "ERROR" else "warnings"
        by_area.setdefault(area, {"area": area, "errors": 0, "warnings": 0})[key] += 1
        c = codes.setdefault((area, code), {"code": code, "area": area, "level": "WARN", "count": 0, "errors": 0,
                                            "last_seen": iso(moment), "line": line, "_m": moment, **run_fields({})})
        c["count"] += 1
        c["errors"] += level == "ERROR"
        if level == "ERROR":
            c["level"] = "ERROR"
        if moment >= c["_m"]:
            c["_m"], c["last_seen"], c["line"] = moment, iso(moment), line
            c.update(run or run_fields({}))  # the run of the last occurrence
        i = bucket_index(moment, w)
        if i is not None:
            points[i][key] += 1

    for area, entries in entries_by_area.items():
        for e in entries:
            if not (w["start"] <= e["moment"] < w["end"]) or e["level"] not in ("ERROR", "WARN") or _skipped(e):
                continue
            if area == "ingest":
                logged_ingest.add((e["fields"].get("run_id"), e["fields"].get("file"), e["fields"].get("code")))
            add(area, e["level"], error_code(e), e["moment"], e["line"], run_fields(e["fields"]))
    for r in ingest_errors:  # records the log never saw (older runs, other log folder); logged ones are not counted twice
        at = parse_time(r.get("at") or "")
        if at is None or not (w["start"] <= at < w["end"]) or (r.get("run_id"), r.get("file"), r.get("code")) in logged_ingest:
            continue
        add("ingest", "ERROR", r.get("code") or "error", at, None, {**run_fields({}), "run_id": r.get("run_id") or ""})

    areas = sorted(by_area.values(), key=lambda a: (-a["errors"], -a["warnings"], a["area"]))
    rows = sorted(codes.values(), key=lambda c: (-c["errors"], -c["count"], c["area"], c["code"]))
    for c in rows:
        c.pop("_m")
        c["log"] = log_ref(c["area"], c.pop("line"))
        c.pop("errors")
    n_err, n_warn = sum(a["errors"] for a in areas), sum(a["warnings"] for a in areas)
    label = {"24h": "24 h", "7d": "7 days", "30d": "30 days"}[range_]
    worst, top = areas[0], (rows[0] if rows else None)
    if n_err or n_warn:
        text = f"{n_err} error{'s' if n_err != 1 else ''} and {n_warn} warning{'s' if n_warn != 1 else ''} in {label}"
        if top:
            text += f", most in {worst['area']}, top cause {top['code']} x {top['count']}"
    else:
        text = f"No errors or warnings in {label}"
    highlights = []
    if n_err or n_warn:
        quiet = [a for a in areas if a["errors"] == 0 and a["warnings"] == 0]
        highlights.append({"metric": "Errors by area", "best": f"clean: {', '.join(a['area'] for a in quiet)}" if quiet else "no clean area",
                           "worst": f"{worst['area']} ({worst['errors']} errors, {worst['warnings']} warnings)"})
    return {
        "range": range_,
        "briefing": {"text": text, "module": "logs", "log": top["log"] if top else log_ref(worst["area"])},
        "by_area": areas, "by_code": rows, "points": points,
        "fallbacks": fallbacks_summary(entries_by_area, w),
        "summary": {"errors": n_err, "warnings": n_warn, "worst_area": worst["area"] if (n_err or n_warn) else None,
                    "top_code": top, "kinds": len(rows), "highlights": highlights},
    }


def fallbacks_summary(entries_by_area: dict[str, list[dict[str, Any]]], w: dict[str, Any]) -> dict[str, Any]:
    """LLM calls that went to the backup model (`model_fallback` WARN lines, core/llm/fallback.py):
    {count, by_use: [{use, count}], last_log} (`last_log` is the agent log when there are none)."""
    by_use: Counter[str] = Counter()
    last: tuple[datetime, str, int | None] | None = None
    for area, entries in entries_by_area.items():
        for e in entries:
            if e["text"] != "model_fallback" or not (w["start"] <= e["moment"] < w["end"]):
                continue
            by_use[e["fields"].get("use") or "?"] += 1
            if last is None or e["moment"] >= last[0]:
                last = (e["moment"], area, e["line"])
    return {"count": sum(by_use.values()),
            "by_use": [{"use": u, "count": c} for u, c in sorted(by_use.items(), key=lambda x: (-x[1], x[0]))],
            "last_log": log_ref(last[1], last[2]) if last else log_ref("agent")}


def error_counts(entries: list[dict[str, Any]]) -> Counter[str]:
    """Error kinds of one area's ERROR lines (for the briefing: '2 x GraphRecursionError')."""
    return Counter(error_code(e) for e in entries if e["level"] == "ERROR")
