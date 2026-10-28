"""Shared helpers of the analytics functions: log loading, small maths (windows: core.timewindow). Pure, no web code."""

from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from core.logs import reader
from core.logs.area_logger import AREAS

RETRIEVAL_TOOLS = ("search_knowledge_base", "find_api", "who_owns", "suggest_missing_api")


def now_utc(now: datetime | None = None) -> datetime:
    return (now or datetime.now(UTC)).astimezone(UTC)


def load_entries(areas: tuple[str, ...] | list[str], since: datetime | None, until: datetime | None = None,
                 logs_dir: Path | None = None) -> dict[str, list[dict[str, Any]]]:
    """Well-formed log entries per area, oldest first, each with a parsed `moment`. Reuses core.logs.reader."""
    out: dict[str, list[dict[str, Any]]] = {}
    for area in areas:
        if area not in AREAS:
            raise ValueError(f"unknown log area {area!r}")
        page = reader.read_entries(area, since, until, limit=10**9, order="asc", logs_dir=logs_dir)
        rows = page["entries"]
        for e in rows:
            e["moment"] = reader.parse_time(e["time"])
        out[area] = rows
    return out


def to_int(value: Any, default: int = 0) -> int:
    try:
        return int(float(str(value)))
    except (TypeError, ValueError):
        return default


def median(values: list[float]) -> float | None:
    if not values:
        return None
    s = sorted(values)
    mid = len(s) // 2
    return float(s[mid]) if len(s) % 2 else (s[mid - 1] + s[mid]) / 2


def pct(part: int, total: int) -> float | None:
    return round(100 * part / total, 1) if total else None


def log_ref(area: str, line: int | None = None, **extra: Any) -> dict[str, Any]:
    ref: dict[str, Any] = {"area": area}
    if line:
        ref["line"] = line
    ref.update({k: v for k, v in extra.items() if v})
    return ref
