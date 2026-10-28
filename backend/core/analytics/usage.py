"""Usage: questions, tokens, cost, answers with a source, answer time and tool use, from the agent log's `turn` lines.

Cost is priced per turn by the model that answered (`model=` on the turn line, registry prices; the CRAG retry's share
by `crag_model=`). Older lines without `model=` (or an unknown id) are priced at the given chat-model prices.

A "question" is a chat turn that was not blocked by a guard. Turns of evaluation runs (session `eval-*`) are real spend
but not user questions: they are counted apart (`eval_turns`, `eval_cost`) so they never inflate the headline numbers.
"""

from datetime import datetime
from typing import Any

from core.analytics._common import (
    bucket_index,
    bucket_label,
    bucket_starts,
    cost_of,
    days_window,
    log_ref,
    median,
    pct,
    to_int,
    window,
)
from core.llm.registry import lookup
from core.timeutil import iso_ms as iso


def _prices(model: str | None, price_in: float, price_out: float) -> tuple[float, float]:
    info = lookup(model) if model and model != "-" else None
    return (info.price_in, info.price_out) if info else (price_in, price_out)


def turn_cost(t: dict[str, Any], price_in: float, price_out: float) -> float:
    """Dollars of one turn: CRAG tokens at the CRAG model's prices, the rest at the answering model's."""
    ci, co = min(t.get("crag_in", 0), t["tokens_in"]), min(t.get("crag_out", 0), t["tokens_out"])
    cost = cost_of(t["tokens_in"] - ci, t["tokens_out"] - co, *_prices(t.get("model"), price_in, price_out))
    if ci or co:
        cost += cost_of(ci, co, *_prices(t.get("crag_model") or t.get("model"), price_in, price_out))
    return cost


def parse_turns(agent_entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Rows for the agent's `turn` lines (not `turn failed`)."""
    out = []
    for e in agent_entries:
        if e["text"] != "turn":
            continue
        f = e["fields"]
        tools = [t for t in f.get("tools", "-").split(",") if t and t != "-"]
        session = f.get("session", "")
        out.append({
            "moment": e["moment"], "line": e["line"], "session": session, "tools": tools, "ms": to_int(f.get("ms")),
            "tokens_in": to_int(f.get("input_tokens")), "tokens_out": to_int(f.get("output_tokens")),
            "results": to_int(f.get("results")), "status": f.get("status", "ok"),
            "eval": session.startswith("eval-"), "model": f.get("model"), "crag_model": f.get("crag_model"),
            "crag_in": to_int(f.get("crag_input_tokens")), "crag_out": to_int(f.get("crag_output_tokens")),
        })
    return out


def is_question(t: dict[str, Any]) -> bool:
    return not t["status"].startswith("blocked")


def answers_with_source(turns: list[dict[str, Any]]) -> tuple[float | None, int, int]:
    """(percent, with a source, answered with a lookup): ok turns that called a tool, and how many returned results."""
    looked = [t for t in turns if t["status"] == "ok" and t["tools"]]
    sourced = sum(1 for t in looked if t["results"] > 0)
    return pct(sourced, len(looked)), sourced, len(looked)


def series(turns: list[dict[str, Any]], w: dict[str, Any], price_in: float, price_out: float) -> list[dict[str, Any]]:
    """One point per bucket (chat questions only) plus eval turns apart."""
    points = [{"t": iso(s), "label": bucket_label(s, w["hourly"]), "date": s.strftime("%Y-%m-%d"), "questions": 0,
               "tokens_in": 0, "tokens_out": 0, "cost": 0.0, "eval_turns": 0, "_ms": [], "_lookups": [], "_first": None}
              for s in bucket_starts(w)]
    for t in turns:
        i = bucket_index(t["moment"], w)
        if i is None or not is_question(t):
            continue
        p = points[i]
        if t["eval"]:
            p["eval_turns"] += 1
            continue
        p["questions"] += 1
        p["tokens_in"] += t["tokens_in"]
        p["tokens_out"] += t["tokens_out"]
        p["cost"] += turn_cost(t, price_in, price_out)
        p["_first"] = p["_first"] or t["line"]
        if t["status"] == "ok":
            p["_ms"].append(t["ms"])
            if t["tools"]:
                p["_lookups"].append(t["results"] > 0)
    for p in points:
        p["cost"] = round(p["cost"], 6)
        p["median_ms"] = median(p.pop("_ms"))
        lookups = p.pop("_lookups")
        p["with_source_pct"] = pct(sum(lookups), len(lookups))
        p["first_line"] = p.pop("_first")
    return points


def tool_usage(agent_entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Per tool: calls, failed calls, average ms, from `tool call` lines."""
    rows: dict[str, dict[str, Any]] = {}
    for e in agent_entries:
        if e["text"] != "tool call":
            continue
        f = e["fields"]
        r = rows.setdefault(f.get("tool", "?"), {"tool": f.get("tool", "?"), "count": 0, "failed": 0, "_ms": 0, "last_line": 0})
        r["count"] += 1
        r["failed"] += f.get("ok") == "False"
        r["_ms"] += to_int(f.get("ms"))
        r["last_line"] = e["line"]
    out = []
    for r in rows.values():
        r["avg_ms"] = round(r.pop("_ms") / r["count"])
        out.append(r)
    return sorted(out, key=lambda r: (-r["count"], r["tool"]))


def usage_report(agent_entries: list[dict[str, Any]], now: datetime, range_: str, price_in: float, price_out: float) -> dict[str, Any]:
    """`price_in` / `price_out`: the chat model's prices, for turn lines without a known `model=`."""
    w = window(range_, now)
    turns = [t for t in parse_turns(agent_entries) if w["start"] <= t["moment"] < w["end"]]
    chat = [t for t in turns if is_question(t) and not t["eval"]]
    points = series(turns, w, price_in, price_out)
    tin, tout = sum(t["tokens_in"] for t in chat), sum(t["tokens_out"] for t in chat)
    cost = sum(turn_cost(t, price_in, price_out) for t in chat)
    ev = [t for t in turns if t["eval"] and is_question(t)]
    ev_cost = sum(turn_cost(t, price_in, price_out) for t in ev)
    src_pct, sourced, looked = answers_with_source(chat)
    ok_ms = [t["ms"] for t in chat if t["status"] == "ok"]
    errors = [t for t in chat if t["status"].startswith("error")]
    window_entries = [e for e in agent_entries if w["start"] <= e["moment"] < w["end"]]
    tools = tool_usage(window_entries)
    busiest = max(points, key=lambda p: p["questions"], default=None)
    busiest = {"label": busiest["label"], "questions": busiest["questions"], "t": busiest["t"]} if busiest and busiest["questions"] else None
    highlights: list[dict[str, Any]] = []
    if busiest:
        quiet = min(points, key=lambda p: p["questions"])
        highlights.append({"metric": "Questions per period", "best": f"busiest {busiest['label']} ({busiest['questions']})",
                           "worst": f"quietest {quiet['label']} ({quiet['questions']})"})
    if tools:
        slow = max(tools, key=lambda r: r["avg_ms"])
        flaky = max(tools, key=lambda r: (r["failed"], r["count"]))
        highlights.append({"metric": "Tools", "best": f"most used {tools[0]['tool']} ({tools[0]['count']} calls)",
                           "worst": f"slowest {slow['tool']} ({slow['avg_ms']} ms avg)"
                           + (f", most failures {flaky['tool']} ({flaky['failed']})" if flaky["failed"] else "")})
    label = {"24h": "24 h", "7d": "7 days", "30d": "30 days"}[range_]
    first = next((t["line"] for t in chat), None)
    if chat:
        text = (f"{len(chat)} question{'s' if len(chat) != 1 else ''} in {label}, cost ${cost:.2f}"
                + (f", {src_pct:.0f}% answered with a source" if src_pct is not None else "")
                + (f", {len(errors)} failed" if errors else ""))
    else:
        text = f"No questions in {label}"
    return {
        "range": range_,
        "briefing": {"text": text, "log": log_ref("agent", first)},
        "totals": {"questions": len(chat), "tokens_in": tin, "tokens_out": tout, "cost": round(cost, 6),
                   "eval_turns": len(ev), "eval_cost": round(ev_cost, 6)},
        "points": points,
        "summary": {
            "answers_with_source_pct": src_pct, "answers_with_source": sourced, "answers_looked_up": looked,
            "median_answer_ms": median([float(x) for x in ok_ms]), "error_turns": len(errors),
            "blocked_turns": sum(1 for t in turns if not is_question(t)),
            "cost_per_question": round(cost / len(chat), 6) if chat else None, "busiest": busiest,
            "highlights": highlights,
        },
        "tools": tools,
    }


def daily(agent_entries: list[dict[str, Any]], now: datetime, days: int, price_in: float, price_out: float) -> list[dict[str, Any]]:
    """Per-day points (chat questions, source %, median ms, cost) for the Overview KPIs and the 14-day chart."""
    w = days_window(days, now)
    return series(parse_turns(agent_entries), w, price_in, price_out)
