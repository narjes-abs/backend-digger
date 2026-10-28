from datetime import UTC, datetime, timedelta

import pytest

from core.logs import reader
from core.timewindow import (
    RANGES,
    Window,
    bucket_window,
    check_range,
    range_span,
    range_window,
)

NOW = datetime(2026, 10, 25, 12, 30, 45, 123456, tzinfo=UTC)


@pytest.mark.parametrize("range_, count, hourly, start, end", [
    ("24h", 24, True, datetime(2026, 10, 24, 13, tzinfo=UTC), datetime(2026, 10, 25, 13, tzinfo=UTC)),
    ("7d", 7, False, datetime(2026, 10, 19, tzinfo=UTC), datetime(2026, 10, 26, tzinfo=UTC)),
    ("30d", 30, False, datetime(2026, 9, 26, tzinfo=UTC), datetime(2026, 10, 26, tzinfo=UTC)),
])
def test_range_window_grid(range_, count, hourly, start, end):
    w = range_window(range_, NOW)
    assert (w.count, w.hourly, w.start, w.end) == (count, hourly, start, end)
    assert w.step == (timedelta(hours=1) if hourly else timedelta(days=1)) and w.end - w.start == w.step * count
    assert w.unit == ("hour" if hourly else "day") and len(w.starts()) == count and w.starts()[0] == start


def test_every_range_has_a_window_and_a_span():
    assert RANGES == ("24h", "7d", "30d")
    assert [range_span(r) for r in RANGES] == [timedelta(hours=24), timedelta(days=7), timedelta(days=30)]
    assert all(range_window(r, NOW).count for r in RANGES)


def test_unknown_range_message_lists_the_known_ones():
    for call in (check_range, range_span, lambda r: range_window(r, NOW)):
        with pytest.raises(ValueError, match=r"unknown range '1y'; expected one of 24h, 7d, 30d"):
            call("1y")


def test_index_contains_and_label():
    w = range_window("24h", NOW)
    assert w.index(w.start) == 0 and w.index(w.end - timedelta(microseconds=1)) == 23 and w.index(NOW) == 23
    assert w.index(w.end) is None and w.index(w.start - timedelta(microseconds=1)) is None
    assert not w.contains(w.end) and w.contains(w.start)
    assert w.label(datetime(2026, 10, 25, 9, tzinfo=UTC)) == "09:00"
    assert range_window("7d", NOW).label(datetime(2026, 10, 25, tzinfo=UTC)) == "10-25"


def test_bucket_window_counts_days_back_from_today():
    w = bucket_window(14, NOW)
    assert isinstance(w, Window) and w.starts()[0] == datetime(2026, 10, 12, tzinfo=UTC) and w.starts()[-1] == datetime(2026, 10, 25, tzinfo=UTC)


def test_reader_and_analytics_share_the_range_vocabulary():
    assert reader.RANGES is RANGES and reader.FIELD_RANGES == (*RANGES, "all")
    for r in RANGES:
        assert range_window(r, NOW).end - range_window(r, NOW).start >= range_span(r)  # the grid covers the trailing span
