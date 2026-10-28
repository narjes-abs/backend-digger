import re
from datetime import UTC, datetime, timedelta, timezone

from core.stats import mean
from core.timeutil import iso_ms, now_ms, now_s, parse_time

MS_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")


def test_iso_ms_truncates_to_milliseconds():
    assert iso_ms(datetime(2026, 1, 2, 3, 4, 5, 123999, tzinfo=UTC)) == "2026-01-02T03:04:05.123Z"
    assert iso_ms(datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)) == "2026-01-02T03:04:05.000Z"


def test_iso_ms_converts_to_utc():
    plus_two = timezone(timedelta(hours=2))
    assert iso_ms(datetime(2026, 1, 2, 5, 0, 0, tzinfo=plus_two)) == "2026-01-02T03:00:00.000Z"


def test_now_formats():
    assert MS_RE.match(now_ms())
    assert re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00$", now_s())


def test_parse_time_round_trips_stored_format():
    assert parse_time("2026-01-02T03:04:05.123Z") == datetime(2026, 1, 2, 3, 4, 5, 123000, tzinfo=UTC)
    assert parse_time("2026-01-02T03:04:05+00:00") == datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)


def test_parse_time_naive_is_utc_and_offsets_convert():
    assert parse_time("2026-01-02T03:04:05") == datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)
    assert parse_time(" 2026-01-02T05:00:00+02:00 ") == datetime(2026, 1, 2, 3, 0, 0, tzinfo=UTC)


def test_parse_time_empty_or_invalid_is_none():
    assert parse_time(None) is None
    assert parse_time("") is None
    assert parse_time("not a time") is None


def test_mean_skips_none_rounds_and_handles_empty():
    assert mean([1, None, 2]) == 1.5
    assert mean([1, 2, 2]) == 1.6667
    assert mean([]) is None
    assert mean([None]) is None
