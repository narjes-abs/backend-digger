"""Semantic search: Chroma similarity. Returns plain hits (id, text, metadata, raw distance), best first."""

from typing import Any

from core.storage import ChromaVectorStore

RawHit = tuple[str, str, dict[str, Any], float]


def chroma_filter(filters: dict[str, Any] | None) -> dict[str, Any] | None:
    """Chroma wants exactly one operator at top level, so several keys become $and."""
    if not filters:
        return None
    items = [{k: v} for k, v in filters.items()]
    return items[0] if len(items) == 1 else {"$and": items}


def semantic_search(store: ChromaVectorStore, query: str, k: int, filters: dict[str, Any] | None = None) -> list[RawHit]:
    """raw score = Chroma distance (lower is closer)."""
    res = store.similarity_search(query, k=k, filter=chroma_filter(filters))
    return [(d.id or "", d.page_content, dict(d.metadata), float(dist)) for d, dist in res]
