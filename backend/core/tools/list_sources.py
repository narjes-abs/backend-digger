"""list_sources: which sources (indexing runs / upload groups) and how many documents the knowledge base holds,
read from the record store (grouped by source, never a flat file list)."""

from typing import Any

from langchain_core.tools import tool

from core.ingest.catalog import list_sources as catalog_sources
from core.tools._common import tool_call

MAX_GROUPS = 30  # source groups listed; the rest is only counted in `more`

_store: Any = None


def _records() -> Any:
    """The record store (built once, on first use)."""
    global _store
    if _store is None:
        from core.storage import SQLiteRecordStore

        _store = SQLiteRecordStore()
    return _store


@tool_call("list_sources", "sources")
def list_sources(records: Any = None) -> dict:
    rows = catalog_sources(records if records is not None else _records())
    groups = [{"name": r["name"], "documents": r["documents"], "chunks": r["chunks"], "status": r["status"]}
              for r in rows]
    out: dict[str, Any] = {"ok": True, "sources": groups[:MAX_GROUPS],
                           "documents": sum(g["documents"] for g in groups),
                           "chunks": sum(g["chunks"] for g in groups)}
    if len(groups) > MAX_GROUPS:
        out["more"] = len(groups) - MAX_GROUPS
    return out


@tool("list_sources", parse_docstring=True)
def list_sources_tool() -> dict:
    """List which sources and how many documents the knowledge base holds.

    Use it for questions like "what docs / sources do you have", "what is indexed", "how many documents".
    Returns one row per source group (name, documents, chunks, status) with the totals; `more` counts groups not
    listed. It does not search the content of the documents and says nothing about any API: use the search tools
    for that.
    """
    return list_sources()
