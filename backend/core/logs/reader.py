"""Read data/logs/<area>.log (+ rotated .1 .2 .3): entries, statistics, raw lines. Pure, no web code.

Line numbers count over the whole history as one file: the oldest rotated file first, the current file last.
Lines that do not match the format (a partial write, a stray traceback) are kept in the raw view but are never entries.
"""

import ast
import re
import threading
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from core.config import get_settings
from core.logs.area_logger import AREAS, BACKUP_COUNT
from core.logs.query import make_predicate
from core.timeutil import iso_ms as _iso
from core.timeutil import parse_time
from core.timewindow import RANGES, check_range, range_span, range_window

READ_AREAS = AREAS  # eval is already in AREAS
LEVELS = ("DEBUG", "INFO", "WARN", "ERROR")
FIELD_RANGES = (*RANGES, "all")
_NUMBER = re.compile(r"^-?\d+(?:\.\d+)?$")
_VALUE_MAX = 60  # longer values are not offered as suggestions
_RANGE_LABEL = {"24h": "24 h", "7d": "7 d", "30d": "30 d"}

_LINE = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)\s+(DEBUG|INFO|WARN|WARNING|ERROR|CRITICAL)\s+\[([\w.-]+)\]\s?(.*)$")
_FIELD = re.compile(r"""(?:^|\s)([A-Za-z_][\w.-]*)=("(?:[^"\\]|\\.)*"|\S*)""")
_QUOTED = re.compile(r"""\bq=('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")""")  # Python repr quoting, may hold spaces
_HITS = re.compile(r"\bhits=(\{[^}]*\})")






def _unquote(value: str) -> str:
    if len(value) >= 2 and value[0] == value[-1] == '"':
        return re.sub(r"\\(.)", lambda m: {"n": "\n", "r": "\r", "t": "\t"}.get(m.group(1), m.group(1)), value[1:-1])
    return value


def parse_line(line: str) -> dict[str, Any] | None:
    """One log line -> {time, level, area, message, text, fields}, or None when it is not a well-formed entry.

    `message` is everything after [area]; `text` is the part before the first key=value pair; `fields` the pairs.
    """
    m = _LINE.match(line.rstrip("\r\n"))
    if not m:
        return None
    moment = parse_time(m.group(1))
    if moment is None:
        return None
    level = {"WARNING": "WARN", "CRITICAL": "ERROR"}.get(m.group(2), m.group(2))
    message = m.group(4)
    fields = {k: _unquote(v) for k, v in _FIELD.findall(message)}
    first = _FIELD.search(message)
    text = (message[: first.start()] if first else message).strip() or message.strip()
    return {"time": _iso(moment), "level": level, "area": m.group(3), "message": message, "text": text, "fields": fields}


def _dir(logs_dir: Path | None) -> Path:
    return Path(logs_dir) if logs_dir else get_settings().logs_dir


def _files(area: str, logs_dir: Path | None) -> list[Path]:
    """Existing files of an area, oldest first (area.log.3 ... area.log.1, area.log)."""
    if area not in READ_AREAS:
        raise ValueError(f"unknown log area {area!r}; expected one of {', '.join(READ_AREAS)}")
    base = _dir(logs_dir)
    names = [f"{area}.log.{i}" for i in range(BACKUP_COUNT, 0, -1)] + [f"{area}.log"]
    return [base / n for n in names if (base / n).is_file()]


_CACHE: dict[Path, tuple[int, int, list[str], list[dict[str, Any]]]] = {}
_CACHE_LOCK = threading.Lock()


def _file_parsed(path: Path) -> tuple[list[str], list[dict[str, Any]]]:
    """The lines and well-formed entries (with `idx`, the 0-based line in the file) of one file, cached by mtime and size.

    The stat is taken before the read, so a write that lands mid-read changes the key and the next call re-reads.
    """
    try:
        st = path.stat()
    except OSError:
        return [], []
    key = (st.st_mtime_ns, st.st_size)
    with _CACHE_LOCK:
        hit = _CACHE.get(path)
    if hit and hit[:2] == key:
        return hit[2], hit[3]
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return [], []
    parts = text.split("\n")
    if parts and parts[-1] == "":
        parts.pop()
    lines = [p.rstrip("\r") for p in parts]
    entries = []
    for idx, raw in enumerate(lines):
        e = parse_line(raw)
        if e:
            e["idx"] = idx
            e["moment"] = parse_time(e["time"])
            entries.append(e)
    with _CACHE_LOCK:
        _CACHE[path] = (*key, lines, entries)
    return lines, entries


def _all_lines(area: str, logs_dir: Path | None = None) -> list[str]:
    out: list[str] = []
    for path in _files(area, logs_dir):
        out.extend(_file_parsed(path)[0])
    return out


def _parsed(area: str, logs_dir: Path | None = None) -> list[dict[str, Any]]:
    """Every well-formed entry in file order, with its 1-based `line` and a parsed `moment`.

    Line numbers count across the files as they are on disk now; a rotation between two requests shifts them,
    which is why each reply carries its own numbering (raw_lines) rather than promising stable ids.
    """
    out: list[dict[str, Any]] = []
    offset = 0
    for path in _files(area, logs_dir):
        lines, entries = _file_parsed(path)
        out.extend({**e, "line": offset + e["idx"] + 1} for e in entries)
        offset += len(lines)
    return out


def search_query(message: str) -> str | None:
    """The question text of a retrieval `search q='...'` message (Python repr quoting), or None."""
    m = _QUOTED.search(message)
    if not m:
        return None
    try:
        value = ast.literal_eval(m.group(1))
    except (ValueError, SyntaxError):
        return m.group(1)[1:-1]
    return value if isinstance(value, str) else None


def search_hits(message: str) -> dict[str, Any] | None:
    """The per-mode hit counts of a retrieval `search ... hits={...}` message, or None."""
    m = _HITS.search(message)
    if not m:
        return None
    try:
        hits = ast.literal_eval(m.group(1))
    except (ValueError, SyntaxError):
        return None
    return hits if isinstance(hits, dict) else None


def find_entries(area: str, texts: tuple[str, ...], logs_dir: Path | None = None) -> list[dict[str, Any]]:
    """Entries of an area whose message text (the part before the first key=value) is one of `texts`, oldest first.

    Each carries its `line` in the numbering of raw_lines, so other modules can link into the Logs view.
    """
    return [_public(e) for e in _parsed(area, logs_dir) if e["text"] in texts]


def _public(e: dict[str, Any]) -> dict[str, Any]:
    return {k: e[k] for k in ("line", "time", "level", "area", "message", "text", "fields")}


def _as_time(value: datetime | str | None) -> datetime | None:
    if value is None or isinstance(value, datetime):
        return value
    return parse_time(value)


def _num(x: float) -> int | float:
    return int(x) if float(x).is_integer() else x


def summarize(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """For the line above the table: counts, errors, warnings and the fastest/slowest `ms` among the rows."""
    timed = [(float(e["fields"]["ms"]), e) for e in rows if _NUMBER.match(e["fields"].get("ms", ""))]
    ms = None
    if timed:
        lo, hi = min(timed, key=lambda p: p[0]), max(timed, key=lambda p: p[0])
        ms = {"count": len(timed), "min": _num(lo[0]), "max": _num(hi[0]), "min_line": lo[1]["line"], "max_line": hi[1]["line"], "min_area": lo[1]["area"], "max_area": hi[1]["area"]}
    return {
        "total": len(rows),
        "errors": sum(1 for e in rows if e["level"] == "ERROR"),
        "warns": sum(1 for e in rows if e["level"] == "WARN"),
        "ms": ms,
    }


def _select(
    entries: list[dict[str, Any]],
    since: datetime | str | None,
    until: datetime | str | None,
    level: str | None,
    text: str | None,
    query: str | None,
    now: datetime | None,
) -> list[dict[str, Any]]:
    """Entries passing the old parameters AND the filter-language query. Raises QueryError for a bad query."""
    lo, hi = _as_time(since), _as_time(until)
    wanted = level.strip().upper() if level else None
    wanted = {"WARNING": "WARN", "CRITICAL": "ERROR"}.get(wanted or "", wanted)
    needle = (text or "").strip().lower()
    pred = make_predicate(query, now)
    return [
        e for e in entries
        if (not wanted or e["level"] == wanted)
        and (not lo or e["moment"] >= lo)
        and (not hi or e["moment"] <= hi)
        and (not needle or needle in e["message"].lower())
        and (pred is None or pred(e))
    ]


def read_entries(
    area: str,
    since: datetime | str | None = None,
    until: datetime | str | None = None,
    level: str | None = None,
    text: str | None = None,
    limit: int = 100,
    offset: int = 0,
    order: str = "desc",
    logs_dir: Path | None = None,
    query: str | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Filtered entries, newest first (order="asc": oldest first). Returns {total, limit, offset, entries, summary}.

    `query` is the filter language (core/logs/query.py), combined with the older parameters by AND.
    """
    rows = _select(_parsed(area, logs_dir), since, until, level, text, query, now)
    rows.sort(key=lambda e: e["line"], reverse=order != "asc")
    limit, offset = max(0, limit), max(0, offset)
    return {"total": len(rows), "limit": limit, "offset": offset, "entries": [_public(e) for e in rows[offset : offset + limit]], "summary": summarize(rows)}


def search_entries(
    query: str | None,
    limit: int = 100,
    offset: int = 0,
    order: str = "desc",
    logs_dir: Path | None = None,
    now: datetime | None = None,
    areas: tuple[str, ...] | None = None,
) -> dict[str, Any]:
    """The same as read_entries over every area at once, by time; `area:` in the query filters which areas answer."""
    rows: list[dict[str, Any]] = []
    for area in areas or READ_AREAS:
        rows.extend(_select(_parsed(area, logs_dir), None, None, None, None, query, now))
    rows.sort(key=lambda e: (e["moment"], e["area"], e["line"]), reverse=order != "asc")
    limit, offset = max(0, limit), max(0, offset)
    return {"total": len(rows), "limit": limit, "offset": offset, "entries": [_public(e) for e in rows[offset : offset + limit]], "summary": summarize(rows)}


def area_fields(area: str, range: str = "24h", now: datetime | None = None, logs_dir: Path | None = None) -> dict[str, Any]:
    """Field names with counts and top values over a time range (or "all"), for the search suggestions."""
    if range not in FIELD_RANGES:
        raise ValueError(f"unknown range {range!r}; expected one of {', '.join(FIELD_RANGES)}")
    now = (now or datetime.now(UTC)).astimezone(UTC)
    entries = _parsed(area, logs_dir)
    if range != "all":
        entries = [e for e in entries if now - range_span(range) <= e["moment"] <= now]
    counts: dict[str, Counter[str]] = {}
    for e in entries:
        for key, value in e["fields"].items():
            counts.setdefault(key, Counter())[value] += 1
    fields = []
    for key, values in counts.items():
        usable = [(v, c) for v, c in values.most_common() if v and len(v) <= _VALUE_MAX and "\n" not in v]
        fields.append({
            "name": key,
            "count": sum(values.values()),
            "distinct": len(values),
            "numeric": all(_NUMBER.match(v) for v in values),
            "values": [{"value": v, "count": c} for v, c in usable[:8]],
        })
    fields.sort(key=lambda f: (-f["count"], f["name"]))
    return {"area": area, "range": range, "total": len(entries), "fields": fields}


def _kind(e: dict[str, Any]) -> str:
    """What went wrong, short: the exception class of error="Cls: ..", else code=, else the message text."""
    f = e["fields"]
    if f.get("error"):
        return f["error"].split(":", 1)[0].strip()[:80]
    return (f.get("code") or e["text"])[:80]


def _verdict(area: str, label: str, total: int, errors: list[dict[str, Any]], warns: int) -> str:
    if not total:
        return f"{area}: no events in {label}"
    if not errors:
        return f"{area}: no errors in {label}" + (f", {warns} warning{'s' if warns != 1 else ''}" if warns else "")
    n = len(errors)
    head = f"{area}: {n} error{'s' if n != 1 else ''} in {label}"
    kinds = Counter(_kind(e) for e in errors).most_common()
    if len(kinds) == 1:
        return f"{head}, {'both' if n == 2 else 'all' if n > 2 else 'it is'} {kinds[0][0]}"
    top = ", ".join(f"{c}x {k}" for k, c in kinds[:2])
    return f"{head}, mostly {top}" + (f" and {len(kinds) - 2} more kind{'s' if len(kinds) > 3 else ''}" if len(kinds) > 2 else "")


def area_stats(area: str, range: str = "24h", now: datetime | None = None, logs_dir: Path | None = None, query: str | None = None) -> dict[str, Any]:
    """Counts per level, events per bucket (hours for 24h, days for 7d/30d) with error share, top messages, verdict.

    With `query` only the matching entries are counted, so the chart follows the search box.
    """
    check_range(range)
    now = (now or datetime.now(UTC)).astimezone(UTC)
    entries = _parsed(area, logs_dir)
    lines = len(_all_lines(area, logs_dir))
    w = range_window(range, now)
    start, end = w.start, w.end
    pred = make_predicate(query, now)
    window = [e for e in entries if start <= e["moment"] < end and (pred is None or pred(e))]
    buckets = []
    for b0 in w.starts():
        buckets.append({"t": _iso(b0), "label": w.label(b0), "info": 0, "warn": 0, "error": 0})
    for e in window:
        b = buckets[w.index(e["moment"])]
        b["error" if e["level"] == "ERROR" else "warn" if e["level"] == "WARN" else "info"] += 1
    for b in buckets:
        tot = b["info"] + b["warn"] + b["error"]
        b["error_share"] = round(100 * b["error"] / tot, 1) if tot else 0.0
    counts = {lv: sum(1 for e in window if e["level"] == lv) for lv in LEVELS}
    total = len(window)
    errors = [e for e in window if e["level"] == "ERROR"]
    busiest = max(buckets, key=lambda b: b["info"] + b["warn"] + b["error"], default=None)
    top: dict[tuple[str, str], dict[str, Any]] = {}
    for e in window:
        row = top.setdefault((e["level"], e["text"]), {"text": e["text"], "level": e["level"], "count": 0, "last_time": e["time"], "line": e["line"]})
        row["count"] += 1
        row["last_time"], row["line"] = e["time"], e["line"]
        row.update(run_fields(e["fields"]))  # the run of the last occurrence
    top_messages = sorted(top.values(), key=lambda r: (-r["count"], r["text"]))[:8]
    label = _RANGE_LABEL[range]
    return {
        "area": area, "range": range, "unit": w.unit, "since": _iso(start), "until": _iso(end),
        "lines": lines, "total": total, "counts": counts,
        "error_share": round(100 * counts["ERROR"] / total, 1) if total else 0.0,
        "problem_share": round(100 * (counts["ERROR"] + counts["WARN"]) / total, 1) if total else 0.0,
        "buckets": buckets,
        "busiest": {"t": busiest["t"], "label": busiest["label"], "events": busiest["info"] + busiest["warn"] + busiest["error"]} if busiest and total else None,
        "top_messages": top_messages,
        "first_time": min(e["time"] for e in entries) if entries else None,
        "last_time": max(e["time"] for e in entries) if entries else None,
        "first_error_line": errors[0]["line"] if errors else None,
        "verdict": _verdict(area, label, total, errors, counts["WARN"]),
        "filtered": pred is not None,
    }


def area_overview(area: str, now: datetime | None = None, logs_dir: Path | None = None) -> dict[str, Any]:
    """One row of GET /logs/areas: lines, errors in the last 24 h, the last entry."""
    now = (now or datetime.now(UTC)).astimezone(UTC)
    entries = _parsed(area, logs_dir)
    cutoff = now - range_span("24h")
    last = entries[-1] if entries else None
    return {
        "area": area,
        "lines": len(_all_lines(area, logs_dir)),
        "errors_24h": sum(1 for e in entries if e["level"] == "ERROR" and cutoff <= e["moment"] <= now),
        "last_entry": _public(last) if last else None,
    }


def run_fields(fields: dict[str, str]) -> dict[str, str]:
    """The run a line belongs to as {run_id, run_name, source} (empty strings for a line without a run)."""
    return {"run_id": fields.get("run_id", ""), "run_name": fields.get("run_name", ""), "source": fields.get("source", ""), "phase": fields.get("phase", "")}


def raw_lines(area: str, from_line: int = 1, to_line: int | None = None, logs_dir: Path | None = None) -> dict[str, Any]:
    """Lines from_line..to_line (1-based, inclusive) as {total, from, to, lines: [{n, text, level}]}."""
    lines = _all_lines(area, logs_dir)
    total = len(lines)
    lo = max(1, from_line)
    hi = total if to_line is None else min(total, to_line)
    out = []
    for n in range(lo, hi + 1):
        parsed = parse_line(lines[n - 1])
        out.append({"n": n, "text": lines[n - 1], "level": parsed["level"] if parsed else None, **run_fields(parsed["fields"] if parsed else {})})
    return {"total": total, "from": lo, "to": hi if out else lo - 1, "lines": out}


def line_at_time(area: str, moment: datetime | str, last: bool = False, logs_dir: Path | None = None) -> int | None:
    """First line at or after `moment` (last=True: last line at or before it); None when there is none."""
    t = _as_time(moment)
    if t is None:
        return None
    hits = [e["line"] for e in _parsed(area, logs_dir) if (e["moment"] <= t if last else e["moment"] >= t)]
    return (hits[-1] if last else hits[0]) if hits else None


def log_files(area: str, logs_dir: Path | None = None) -> list[Path]:
    """Files of an area, oldest first (for the download)."""
    return _files(area, logs_dir)


RUNS_MAX = 200


def list_runs(range: str = "24h", now: datetime | None = None, logs_dir: Path | None = None) -> dict[str, Any]:
    """Runs seen in the logs over the range: lines grouped by their run_id field, newest activity first (max 200).

    Lines without a run_id (older files, background work) are not listed. name and source come from the first
    line of the run that carries them.
    """
    check_range(range)
    now = (now or datetime.now(UTC)).astimezone(UTC)
    start = now - range_span(range)
    runs: dict[str, dict[str, Any]] = {}
    for area in READ_AREAS:
        for e in _parsed(area, logs_dir):
            run_id = e["fields"].get("run_id")
            if not run_id or not start <= e["moment"] <= now:
                continue
            run = runs.setdefault(run_id, {"run_id": run_id, "run_name": "", "source": "", "phase": "", "areas": set(), "first_time": e["time"], "last_time": e["time"], "total": 0, "errors": 0, "warnings": 0, "_phase_at": ""})
            if e["time"] < run["first_time"] or (e["time"] == run["first_time"] and not run["run_name"]):
                run["first_time"] = e["time"]
            run["last_time"] = max(run["last_time"], e["time"])
            run["run_name"] = run["run_name"] or e["fields"].get("run_name", "")
            run["source"] = run["source"] or e["fields"].get("source", "")
            if e["fields"].get("phase") and e["time"] >= run["_phase_at"]:  # the latest step seen
                run["phase"], run["_phase_at"] = e["fields"]["phase"], e["time"]
            run["areas"].add(area)
            run["total"] += 1
            run["errors"] += e["level"] == "ERROR"
            run["warnings"] += e["level"] == "WARN"
    rows = sorted(runs.values(), key=lambda r: r["last_time"], reverse=True)[:RUNS_MAX]
    for r in rows:
        r.pop("_phase_at")
        r["areas"] = [a for a in READ_AREAS if a in r["areas"]]
    return {"runs": rows}


def run_index(logs_dir: Path | None = None) -> dict[str, dict[str, str]]:
    """{run_id: {run_name, source}} from every log line that carries them (any age), for rows that only know a run id."""
    found: dict[str, dict[str, str]] = {}
    for area in READ_AREAS:
        for e in _parsed(area, logs_dir):
            run_id = e["fields"].get("run_id")
            if run_id:
                row = found.setdefault(run_id, {"run_name": "", "source": ""})
                row["run_name"] = row["run_name"] or e["fields"].get("run_name", "")
                row["source"] = row["source"] or e["fields"].get("source", "")
    return found
