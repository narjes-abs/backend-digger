"""Keyword search: SQLite FTS5 / BM25, with an exact-API boost.

If the query holds `METHOD /path` or `/path`, chunks whose metadata `api_key` (method given) or `path` equals it
are put first and reported as exact matches (they are fetched by metadata, so they appear even when BM25 would
rank them below the cut).
"""

import re
from typing import Any

from core.retrieval.semantic import RawHit
from core.storage import SQLiteKeywordStore

_METHOD_PATH = re.compile(r"\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(/[\w{}\-./:]*[\w}/])", re.IGNORECASE)
_PATH = re.compile(r"(?<![\w/])(/[\w{}\-./:]*[\w}])")


def exact_api_filter(query: str) -> dict[str, str] | None:
    """Metadata filter for the API named in the query ({"api_key": "POST /v2/x"} or {"path": "/v2/x"}), or None."""
    m = _METHOD_PATH.search(query)
    if m:
        return {"api_key": f"{m.group(1).upper()} {m.group(2).rstrip('/') or '/'}"}
    m = _PATH.search(query)
    return {"path": m.group(1)} if m else None


def keyword_search(
    store: SQLiteKeywordStore, query: str, k: int, filters: dict[str, Any] | None = None
) -> tuple[list[RawHit], set[str]]:
    """(hits best first, ids of exact API matches). raw score = -bm25 (higher is better); exact hits come first."""
    hits = store.search(query, k=k, filter=filters or None)
    api = exact_api_filter(query)
    if not api:
        return hits, set()
    exact = store.search(query, k=k, filter={**(filters or {}), **api})
    if not exact:
        return hits, set()
    ids = {h[0] for h in exact}
    return [*exact, *(h for h in hits if h[0] not in ids)][:k], ids
