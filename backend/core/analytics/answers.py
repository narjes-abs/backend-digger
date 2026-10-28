"""Answers: how chat answers fared in the answer check (passed first try, retried, partial) and what users rated them.

Data comes from the feedback store (`answers` + `feedback` tables), not from log parsing. Evaluation turns (session
`eval-*`) are left out, as in usage. "Checked" = turns whose check status is pass, retried or partial (skipped is not
checked). Every number has the same number over the previous equal window, for comparison.
"""

import json
from datetime import datetime, timedelta
from typing import Any

from core.agent.check import GENERATION, RETRIEVAL
from core.analytics._common import (
    bucket_index,
    bucket_label,
    bucket_starts,
    log_ref,
    pct,
    window,
)
from core.logs.reader import parse_time
from core.timeutil import iso_ms as iso

CHECKED = ("pass", "retried", "partial")
FEEDBACK_ROWS = 50
LOG_BEFORE = timedelta(minutes=2)  # a turn's log lines come before its answer row is written
LOG_AFTER = timedelta(seconds=5)


def _chat(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [r for r in rows if not str(r.get("session_id") or "").startswith("eval-")]


def _reasons(row: dict[str, Any]) -> list[str]:
    return [x for x in str(row.get("reasons") or "").split(",") if x]


def phase_of(reason: str) -> str:
    return "generation" if reason in GENERATION else "retrieval" if reason in RETRIEVAL else "other"


def _log_around(*times: str | None) -> dict[str, Any]:
    """Agent-log reference for the time around one answer (the viewer opens that range)."""
    moment = next((m for t in times if t and (m := parse_time(t)) is not None), None)
    if moment is None:
        return log_ref("agent")
    return log_ref("agent", **{"from": iso(moment - LOG_BEFORE), "to": iso(moment + LOG_AFTER)})


def latest_per_message(ratings: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Only the newest rating of each message (a user who changes their mind counts once). Input newest first."""
    seen: set[str] = set()
    out = []
    for r in ratings:
        if r["message_id"] in seen:
            continue
        seen.add(r["message_id"])
        out.append(r)
    return out


def totals(answers: list[dict[str, Any]], ratings: list[dict[str, Any]]) -> dict[str, Any]:
    """Counts of one window; a message rated more than once counts with its latest rating only."""
    ratings = latest_per_message(ratings)
    by = {st: sum(1 for a in answers if a.get("check_status") == st) for st in (*CHECKED, "skipped")}
    extra = [int(a.get("check_ms") or 0) for a in answers if a.get("check_status") == "retried"]
    return {"turns": len(answers), "checked": sum(by[st] for st in CHECKED), "pass_first": by["pass"],
            "retried": by["retried"], "partial": by["partial"], "skipped": by["skipped"],
            "thumbs_up": sum(1 for r in ratings if r["rating"] == "up"),
            "thumbs_down": sum(1 for r in ratings if r["rating"] == "down"),
            "avg_extra_ms": round(sum(extra) / len(extra)) if extra else 0}


def rates(t: dict[str, Any]) -> dict[str, float]:
    """Percent of checked turns per status, and percent thumbs up of all ratings; 0.0 when there is nothing."""
    rated = t["thumbs_up"] + t["thumbs_down"]
    return {"pass_first_pct": pct(t["pass_first"], t["checked"]) or 0.0,
            "retried_pct": pct(t["retried"], t["checked"]) or 0.0,
            "partial_pct": pct(t["partial"], t["checked"]) or 0.0,
            "thumbs_up_pct": pct(t["thumbs_up"], rated) or 0.0}


def feedback_row(r: dict[str, Any]) -> dict[str, Any]:
    """One rating with what it rated: question, headline, check outcome and the APIs the answer named."""
    try:
        answer = json.loads(r["answer_json"]) if r.get("answer_json") else {}
    except ValueError:
        answer = {}
    apis = [it["api_key"] for it in answer.get("items") or [] if isinstance(it, dict) and it.get("api_key")]
    row = {"message_id": r["message_id"], "created_at": r["created_at"], "rating": r["rating"],
           "question": r.get("question") or "", "headline": answer.get("headline") or "",
           "check_status": r.get("check_status") or "", "reasons": _reasons(r),
           "apis": list(dict.fromkeys(apis)), "log": _log_around(r.get("answer_at"), r.get("created_at"))}
    if r.get("comment"):
        row["comment"] = r["comment"]
    return row


def _window_rows(feedback: Any, start: datetime, end: datetime) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    since, until = iso(start), iso(end)
    return (_chat(feedback.answers_between(since, until)),
            _chat(feedback.ratings(since=since, until=until)))


def answers_report(feedback: Any, now: datetime, range_: str) -> dict[str, Any]:
    w = window(range_, now)
    span = w["end"] - w["start"]
    answers, ratings = _window_rows(feedback, w["start"], w["end"])
    prev_answers, prev_ratings = _window_rows(feedback, w["start"] - span, w["start"])
    cur, prev = totals(answers, ratings), totals(prev_answers, prev_ratings)

    points = [{"t": iso(s), "label": bucket_label(s, w["hourly"]), "turns": 0, "pass_first": 0, "retried": 0,
               "partial": 0, "skipped": 0} for s in bucket_starts(w)]
    key = {"pass": "pass_first", "retried": "retried", "partial": "partial", "skipped": "skipped"}
    reasons: dict[str, dict[str, Any]] = {}
    for a in answers:
        moment = parse_time(a.get("created_at") or "")
        i = bucket_index(moment, w) if moment else None
        if i is not None:
            points[i]["turns"] += 1
            if a.get("check_status") in key:
                points[i][key[a["check_status"]]] += 1
        for reason in _reasons(a):
            r = reasons.setdefault(reason, {"reason": reason, "phase": phase_of(reason), "count": 0, "_last": None})
            r["count"] += 1
            r["_last"] = a.get("created_at")
    reason_rows = []
    for r in sorted(reasons.values(), key=lambda r: (-r["count"], r["reason"])):
        reason_rows.append({**{k: v for k, v in r.items() if k != "_last"}, "log": _log_around(r["_last"])})

    newest = ratings[:FEEDBACK_ROWS]  # newest first; then thumbs-down first (stable: each group stays newest first)
    newest.sort(key=lambda r: r["rating"] != "down")
    label = {"24h": "24 h", "7d": "7 days", "30d": "30 days"}[range_]
    cr = rates(cur)
    text = (f"{cur['checked']} checked answer{'s' if cur['checked'] != 1 else ''} in {label}: "
            f"{cr['pass_first_pct']:.0f}% passed first try, {cr['retried_pct']:.0f}% needed a retry, "
            f"{cr['partial_pct']:.0f}% partial" if cur["checked"] else f"No checked answers in {label}")
    return {
        "range": range_,
        "briefing": {"text": text, "module": "reports", "log": log_ref("agent")},
        "totals": cur, "previous": prev,
        "rates": cr, "previous_rates": rates(prev),
        "points": points,
        "reasons": reason_rows,
        "feedback": [feedback_row(r) for r in newest],
    }


def feedback_list(feedback: Any, rating: str | None = None, limit: int = FEEDBACK_ROWS) -> list[dict[str, Any]]:
    """GET /feedback rows: the newest `limit` chat ratings (optionally only one rating), thumbs-down first, each
    group newest first."""
    rows = feedback.ratings(rating=rating, limit=limit, chat_only=True)
    rows.sort(key=lambda r: r["rating"] != "down")  # stable: keeps newest first within each rating
    return [feedback_row(r) for r in rows]


def overview_kpis(feedback: Any, now: datetime) -> list[dict[str, Any]]:
    """The Overview's answer KPIs over 7 days, each compared with the 7 days before (the Answers report's numbers)."""
    r = answers_report(feedback, now, "7d")
    cur, prev, cr, pr = r["totals"], r["previous"], r["rates"], r["previous_rates"]
    rated, prev_rated = cur["thumbs_up"] + cur["thumbs_down"], prev["thumbs_up"] + prev["thumbs_down"]
    specs = [
        ("first_try_pass", "Passed first try", "pass_first_pct", "higher", cur["checked"], prev["checked"],
         f"{cur['checked']} checked answers, 7 days"),
        ("retried", "Needed a retry", "retried_pct", "lower", cur["checked"], prev["checked"],
         f"{cur['checked']} checked answers, 7 days"),
        ("partial", "Partial answers", "partial_pct", "lower", cur["checked"], prev["checked"],
         f"{cur['checked']} checked answers, 7 days"),
        ("thumbs_up", "Helpful (thumbs up)", "thumbs_up_pct", "higher", rated, prev_rated, f"{rated} rating{'s' if rated != 1 else ''}"),
    ]
    out = []
    for id_, label, key, better, n, prev_n, hint in specs:
        kpi: dict[str, Any] = {"id": id_, "label": label, "value": f"{cr[key]:.1f}%" if n else "-",
                               "raw": cr[key] if n else 0, "hint": hint, "log": log_ref("agent"), "module": "reports"}
        if n and prev_n:  # no comparison against an empty previous week
            kpi["compare"] = {"prev": pr[key], "better": better, "unit": "pp"}
        out.append(kpi)
    return out
