"""Usage: questions, tokens, cost, answers with a source, answer time and tool use, from the agent log's `turn` lines.

Cost is priced per turn, each model's tokens at its own registry prices (`by_model=use|model|in|out,...` on the turn
line: the agent, query translation, follow-ups, the jev picker and the answer check's retry). Older lines without
`by_model=` are priced by the model that answered (`model=`; the CRAG retry's share by `crag_model=`); lines without
`model=` (or an unknown id) as the given chat model.

A "question" is a chat turn that was not blocked by a guard. Turns of evaluation runs (session `eval-*`) are real spend
but not user questions: they are counted apart (`eval_turns`, `eval_cost`) so they never inflate the headline numbers.
"""

from datetime import datetime
from typing import Any

from core.analytics._common import (
    log_ref,
    median,
    pct,
    to_int,
)
from core.llm.registry import cost as model_cost
from core.timeutil import iso_ms as iso
from core.timewindow import Window, bucket_window, range_window


def turn_cost(t: dict[str, Any], fallback: str) -> float:
    """Dollars of one turn: each `by_model` part at its own model's prices (a part whose model is not known at the
    answering model's). Older lines without `by_model`: CRAG tokens at the CRAG model's prices, the rest at the
    answering model's."""
    model = _logged(t.get("model"))
    if t.get("by_model"):
        return sum(model_cost(_logged(m) or model, i, o, fallback) for _use, m, i, o in t["by_model"])
    ci, co = min(t.get("crag_in", 0), t["tokens_in"]), min(t.get("crag_out", 0), t["tokens_out"])
    total = model_cost(model, t["tokens_in"] - ci, t["tokens_out"] - co, fallback)
    if ci or co:
        total += model_cost(_logged(t.get("crag_model")) or model, ci, co, fallback)
    return total


def _logged(model: str | None) -> str | None:
    """A turn line's `model=` value; `-` and missing mean the line did not say."""
    return None if model == "-" else model or None


def parse_by_model(text: str | None) -> list[tuple[str, str, int, int]]:
    """A turn line's `by_model=use|model|in|out,...` as [(use, model, in, out)]; [] when absent or unreadable."""
    out = []
    for part in (text or "").split(","):
        bits = part.split("|")
        if len(bits) == 4:
            out.append((bits[0], bits[1], to_int(bits[2]), to_int(bits[3])))
    return out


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
            "by_model": parse_by_model(f.get("by_model")),
        })
    return out


def is_question(t: dict[str, Any]) -> bool:
    return not t["status"].startswith("blocked")


def answers_with_source(turns: list[dict[str, Any]]) -> tuple[float | None, int, int]:
    """(percent, with a source, answered with a lookup): ok turns that called a tool, and how many returned results."""
    looked = [t for t in turns if t["status"] == "ok" and t["tools"]]
    sourced = sum(1 for t in looked if t["results"] > 0)
    return pct(sourced, len(looked)), sourced, len(looked)


def series(turns: list[dict[str, Any]], w: Window, fallback: str) -> list[dict[str, Any]]:
    """One point per bucket (chat questions only) plus eval turns apart."""
    points = [{"t": iso(s), "label": w.label(s), "date": s.strftime("%Y-%m-%d"), "questions": 0,
               "tokens_in": 0, "tokens_out": 0, "cost": 0.0, "eval_turns": 0, "_ms": [], "_lookups": [], "_first": None}
              for s in w.starts()]
    for t in turns:
        i = w.index(t["moment"])
        if i is None or not is_question(t):
            continue
        p = points[i]
        if t["eval"]:
            p["eval_turns"] += 1
            continue
        p["questions"] += 1
        p["tokens_in"] += t["tokens_in"]
        p["tokens_out"] += t["tokens_out"]
        p["cost"] += turn_cost(t, fallback)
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


def usage_report(agent_entries: list[dict[str, Any]], now: datetime, range_: str, fallback: str) -> dict[str, Any]:
    """`fallback`: the chat model id, pricing turn lines without a known `model=`."""
    w = range_window(range_, now)
    turns = [t for t in parse_turns(agent_entries) if w.contains(t["moment"])]
    chat = [t for t in turns if is_question(t) and not t["eval"]]
    points = series(turns, w, fallback)
    tin, tout = sum(t["tokens_in"] for t in chat), sum(t["tokens_out"] for t in chat)
    cost = sum(turn_cost(t, fallback) for t in chat)
    ev = [t for t in turns if t["eval"] and is_question(t)]
    ev_cost = sum(turn_cost(t, fallback) for t in ev)
    src_pct, sourced, looked = answers_with_source(chat)
    ok_ms = [t["ms"] for t in chat if t["status"] == "ok"]
    errors = [t for t in chat if t["status"].startswith("error")]
    window_entries = [e for e in agent_entries if w.contains(e["moment"])]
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


def daily(agent_entries: list[dict[str, Any]], now: datetime, days: int, fallback: str) -> list[dict[str, Any]]:
    """Per-day points (chat questions, source %, median ms, cost) for the Overview KPIs and the 14-day chart."""
    w = bucket_window(days, now)
    return series(parse_turns(agent_entries), w, fallback)
