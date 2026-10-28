"""Small shared statistics helpers."""

from collections.abc import Sequence


def mean(vals: Sequence[float | None]) -> float | None:
    """Mean of the values that are not None, rounded to 4 places; None when there are none."""
    v = [x for x in vals if x is not None]
    return round(sum(v) / len(v), 4) if v else None
