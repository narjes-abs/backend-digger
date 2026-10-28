"""Logs API: areas, filtered entries, cross-area search, field suggestions, statistics, raw lines and the file download. Parsing lives in core/logs/reader.py."""

from collections.abc import Iterator

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import PlainTextResponse, StreamingResponse

from core.logs import reader
from core.logs.query import QueryError

router = APIRouter(prefix="/logs", tags=["logs"])
RAW_MAX_LINES = 2000


def _area(area: str) -> str:
    if area not in reader.READ_AREAS:
        raise HTTPException(404, f"Unknown log area. Choose one of {', '.join(reader.READ_AREAS)}.")
    return area


def _time(value: str | None, name: str):
    if not value:
        return None
    moment = reader.parse_time(value)
    if moment is None:
        raise HTTPException(422, f"{name} is not an ISO time")
    return moment


def _bad_query(err: QueryError) -> HTTPException:
    """A readable 400 (not a 500): the message names the position, e.g. "Missing ')' to close this '(' at position 1"."""
    return HTTPException(400, f"Invalid query: {err}")


@router.get("/areas")
def areas():
    return [reader.area_overview(a) for a in reader.READ_AREAS]


@router.get("/runs")
def runs(range: str = Query("24h", pattern="^(24h|7d|30d)$")):
    """Runs (ingest, evaluation, chat) found in the logs: id, name, source, areas, first/last time, line/error/warning counts."""
    return reader.list_runs(range)


@router.get("/search")
def search(
    q: str = Query("", max_length=500, description="Filter language, see docs/design-dev-console.md section 4.6; area: filters the areas"),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    order: str = Query("desc", pattern="^(asc|desc)$"),
):
    """Entries of all areas at once, newest first; every row names its area."""
    try:
        return reader.search_entries(q, limit, offset, order)
    except QueryError as err:
        raise _bad_query(err) from err


@router.get("/{area}/entries")
def entries(
    area: str,
    since: str | None = None,
    until: str | None = None,
    level: str | None = Query(None, pattern="(?i)^(debug|info|warn|warning|error|critical)$"),
    text: str | None = Query(None, max_length=200),
    q: str = Query("", max_length=500, description="Filter language, see docs/design-dev-console.md section 4.6; ANDed with the other filters"),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    order: str = Query("desc", pattern="^(asc|desc)$"),
):
    try:
        return reader.read_entries(_area(area), _time(since, "since"), _time(until, "until"), level, text, limit, offset, order, query=q)
    except QueryError as err:
        raise _bad_query(err) from err


@router.get("/{area}/stats")
def stats(area: str, range: str = Query("24h", pattern="^(24h|7d|30d)$"), q: str = Query("", max_length=500)):
    """Counts and buckets over the range; with `q` only matching entries are counted (the chart follows the search)."""
    try:
        return reader.area_stats(_area(area), range, query=q)
    except QueryError as err:
        raise _bad_query(err) from err


@router.get("/{area}/fields")
def fields(area: str, range: str = Query("24h", pattern="^(24h|7d|30d|all)$")):
    """Field names with counts and top values over the range, for search suggestions."""
    return reader.area_fields(_area(area), range)


@router.get("/{area}/raw")
def raw(
    area: str,
    from_line: int = Query(1, alias="from", ge=1),
    to_line: int | None = Query(None, alias="to", ge=1),
    from_time: str | None = None,
    to_time: str | None = None,
    format: str = Query("text", pattern="^(text|json)$"),
):
    """Lines from..to (at most 2000) with line numbers. `from_time`/`to_time` pick the lines by time instead."""
    _area(area)
    if from_time:
        from_line = reader.line_at_time(area, _time(from_time, "from_time")) or from_line
    if to_time:
        to_line = reader.line_at_time(area, _time(to_time, "to_time"), last=True) or to_line
    hi = from_line + RAW_MAX_LINES - 1
    to_line = hi if to_line is None else min(to_line, hi)
    data = reader.raw_lines(area, from_line, to_line)
    if format == "json":
        return data
    width = len(str(max(data["total"], 1)))
    body = "\n".join(f"{line['n']:>{width}}  {line['text']}" for line in data["lines"])
    return PlainTextResponse(body + "\n" if body else "", headers={"X-Total-Lines": str(data["total"]), "X-Content-Type-Options": "nosniff"})


@router.get("/{area}/file")
def file(area: str):
    """The whole history of an area (rotated files first) as one plain text download."""
    paths = reader.log_files(_area(area))
    if not paths:
        raise HTTPException(404, "No log file yet for this area")

    def chunks() -> Iterator[bytes]:
        for p in paths:
            with p.open("rb") as fh:
                while block := fh.read(65536):
                    yield block

    return StreamingResponse(chunks(), media_type="text/plain; charset=utf-8",
                             headers={"Content-Disposition": f'attachment; filename="{area}.log"', "X-Content-Type-Options": "nosniff"})
