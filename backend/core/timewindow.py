"""Report ranges and their bucket grids: one vocabulary (24h, 7d, 30d) for the log views and the analytics reports. Pure."""

from dataclasses import dataclass
from datetime import datetime, timedelta

RANGES = ("24h", "7d", "30d")
_BUCKETS = {"24h": (24, True), "7d": (7, False), "30d": (30, False)}  # (bucket count, hourly buckets)
_HOUR, _DAY = timedelta(hours=1), timedelta(days=1)


@dataclass(frozen=True)
class Window:
    """`count` equal buckets of `step` from `start` to `end` (exclusive); the last bucket holds the `now` it was made for."""

    start: datetime
    end: datetime
    step: timedelta
    count: int
    hourly: bool

    @property
    def unit(self) -> str:
        return "hour" if self.hourly else "day"

    def contains(self, moment: datetime) -> bool:
        return self.start <= moment < self.end

    def starts(self) -> list[datetime]:
        return [self.start + self.step * i for i in range(self.count)]

    def index(self, moment: datetime) -> int | None:
        """The bucket that holds `moment`, None outside the window."""
        return int((moment - self.start) / self.step) if self.contains(moment) else None

    def label(self, moment: datetime) -> str:
        return moment.strftime("%H:00" if self.hourly else "%m-%d")


def check_range(range_: str) -> str:
    if range_ not in _BUCKETS:
        raise ValueError(f"unknown range {range_!r}; expected one of {', '.join(RANGES)}")
    return range_


def bucket_window(count: int, now: datetime, hourly: bool = False) -> Window:
    step = _HOUR if hourly else _DAY
    floor = now.replace(minute=0, second=0, microsecond=0) if hourly else now.replace(hour=0, minute=0, second=0, microsecond=0)
    end = floor + step
    return Window(end - step * count, end, step, count, hourly)


def range_window(range_: str, now: datetime) -> Window:
    """Buckets of a report range: hours for 24h, days for 7d and 30d; the last bucket holds `now`."""
    count, hourly = _BUCKETS[check_range(range_)]
    return bucket_window(count, now, hourly)


def range_span(range_: str) -> timedelta:
    """How far back a range reaches from `now` (a trailing span, not aligned to the bucket grid)."""
    count, hourly = _BUCKETS[check_range(range_)]
    return (_HOUR if hourly else _DAY) * count
