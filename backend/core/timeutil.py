"""Shared time helpers. Stored timestamp formats: `now_ms` (UTC, `...T12:00:00.123Z`) and `now_s` (UTC, `...T12:00:00+00:00`)."""

from datetime import UTC, datetime


def iso_ms(moment: datetime) -> str:
    """`2026-01-01T12:00:00.123Z` (UTC, millisecond precision, truncated)."""
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"


def now_ms() -> str:
    return iso_ms(datetime.now(UTC))


def now_s() -> str:
    """`2026-01-01T12:00:00+00:00` (UTC, seconds)."""
    return datetime.now(UTC).isoformat(timespec="seconds")


def parse_time(value: str | None) -> datetime | None:
    """ISO text to an aware UTC datetime; a naive value counts as UTC; None for empty or invalid text."""
    if not value:
        return None
    try:
        moment = datetime.fromisoformat(value.strip())
    except ValueError:
        return None
    return moment.replace(tzinfo=UTC) if moment.tzinfo is None else moment.astimezone(UTC)
