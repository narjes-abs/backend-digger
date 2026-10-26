"""Shared helpers of the analytics functions: time windows, log loading, small maths. Pure, no web code."""

import ast
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from core.logs import reader
from core.logs.area_logger import AREAS

RANGES = ("24h", "7d", "30d")
_COUNT = {"24h": 24, "7d": 7, "30d": 30}
RETRIEVAL_TOOLS = ("search_knowledge_base", "find_api", "who_owns", "suggest_missing_api")


def now_utc(now: datetime | None = None) -> datetime:
    return (now or datetime.now(UTC)).astimezone(UTC)


def iso(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"


def window(range_: str, now: datetime) -> dict[str, Any]:
    """Buckets of a report range: hours for 24h, days for 7d and 30d; the last bucket holds `now`."""
    if range_ not in _COUNT:
        raise ValueError(f"unknown range {range_!r}; expected one of {', '.join(RANGES)}")
    return days_window(_COUNT[range_], now, hourly=range_ == "24h")


def days_window(count: int, now: datetime, hourly: bool = False) -> dict[str, Any]:
    step = timedelta(hours=1) if hourly else timedelta(days=1)
    floor = now.replace(minute=0, second=0, microsecond=0) if hourly else now.replace(hour=0, minute=0, second=0, microsecond=0)
    end = floor + step
    return {"start": end - step * count, "end": end, "step": step, "count": count, "hourly": hourly}


def bucket_starts(w: dict[str, Any]) -> list[datetime]:
    return [w["start"] + w["step"] * i for i in range(w["count"])]


def bucket_label(moment: datetime, hourly: bool) -> str:
    return moment.strftime("%H:00" if hourly else "%m-%d")


def bucket_index(moment: datetime, w: dict[str, Any]) -> int | None:
    if not (w["start"] <= moment < w["end"]):
        return None
    return int((moment - w["start"]) / w["step"])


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


def cost_of(tokens_in: int, tokens_out: int, price_in: float, price_out: float) -> float:
    """Dollars; prices are per million tokens (core/llm/registry.py)."""
    return (tokens_in * price_in + tokens_out * price_out) / 1_000_000


def log_ref(area: str, line: int | None = None, **extra: Any) -> dict[str, Any]:
    ref: dict[str, Any] = {"area": area}
    if line:
        ref["line"] = line
    ref.update({k: v for k, v in extra.items() if v})
    return ref


_QUOTED = re.compile(r"""\bq=('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")""")


def search_query(message: str) -> str | None:
    """The question text of a retrieval `search q='...'` line (Python repr quoting)."""
    m = _QUOTED.search(message)
    if not m:
        return None
    try:
        value = ast.literal_eval(m.group(1))
    except (ValueError, SyntaxError):
        return m.group(1)[1:-1]
    return value if isinstance(value, str) else None
