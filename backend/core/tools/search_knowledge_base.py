"""search_knowledge_base: general retrieval over the knowledge base (semantic, keyword or hybrid)."""

from typing import Any

from langchain_core.tools import tool

from core.config import Settings
from core.retrieval import Stores, search
from core.tools._common import compact_hit, default_stores, tool_call, top_hits


@tool_call("search_knowledge_base", "results")
def search_knowledge_base(
    query: str,
    mode: str | None = None,
    filters: dict[str, Any] | None = None,
    k: int | None = None,
    stores: Stores | None = None,
    settings: Settings | None = None,
) -> dict:
    report = search(query, [mode] if mode else None, k=k, filters=filters, stores=stores or default_stores(),
                    settings=settings)
    hits = top_hits(report)
    return {
        "ok": True,
        "query": query,
        "mode": report.modes[0],
        "filters": report.filters,
        "results": [compact_hit(h) for h in hits],
        "no_good_match": report.summary.no_good_match,
    }


@tool("search_knowledge_base", parse_docstring=True)
def search_knowledge_base_tool(query: str, mode: str | None = None, filters: dict[str, Any] | None = None) -> dict:
    """Search the documentation (API specs, Postman collections, team docs, FAQs) for passages that answer a question.

    Use this for open questions and "look up / find out how ..." requests: how something works, which API does a
    job, what an error code means, what a document says, what a flow does. Do NOT use it to look up one named
    endpoint "METHOD /path" (use find_api), to ask who owns something (use who_owns), or to ask whether an endpoint
    for a feature exists (use suggest_missing_api). Do NOT use it for greetings, jokes, off-domain questions or
    requests to change an account (answer or decline without tools). Returns the best passages with source file, location, api_key (e.g. "POST /v2/refunds", when the
    passage describes one API), a 0-1 score and a weak flag. When every result is weak or no_good_match is true, the
    knowledge base probably has no answer: say so instead of guessing.

    Args:
        query: The question in plain words as a full standalone sentence, e.g. "How is an order cancelled?" or "How can a webhook request be verified?" (not "and for mobile?"). Do not invent file names or product names.
        mode: Optional. "hybrid" (default, best for most questions), "semantic" (meaning, paraphrases) or "keyword"
            (exact words, identifiers, error codes).
        filters: Optional exact-match metadata filters. Allowed keys: method (GET, POST, ...), path (e.g.
            "/v2/refunds"), team, status ("active" or "deprecated"), platforms, type, source (file name). Example:
            {"team": "payments", "status": "active"}.
    """
    return search_knowledge_base(query, mode=mode, filters=filters)
