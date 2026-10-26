"""find_api: exact lookup of one API by method + path (metadata api_key / path in the keyword store)."""

from langchain_core.tools import tool

from core.retrieval import Stores
from core.retrieval.keyword import exact_api_filter
from core.tools._common import SNIPPET_CHARS, keyword_store, tool_call

LIMIT = 5


def _row(hit: tuple) -> dict:
    id_, text, meta, _ = hit
    return {
        "id": id_,
        "source": meta.get("source", ""),
        "location": meta.get("location", ""),
        "api_key": meta.get("api_key"),
        "method": meta.get("method"),
        "path": meta.get("path"),
        "team": meta.get("team"),
        "status": meta.get("status"),
        "snippet": text[:SNIPPET_CHARS],
    }


@tool_call("find_api", "results")
def find_api(method_or_path: str, stores: Stores | None = None) -> dict:
    flt = exact_api_filter(method_or_path)
    if not flt:
        return {"ok": True, "found": False, "query": method_or_path, "results": [],
                "message": "No endpoint like 'POST /v2/orders' or '/v2/orders' found in the input. "
                           "Use search_knowledge_base for topics."}
    store = keyword_store(stores)
    match, note = next(iter(flt)), None
    rows = store.search(method_or_path, k=LIMIT, filter=flt)
    if not rows and match == "api_key":  # method not documented: show what the path does offer
        path = flt["api_key"].split(" ", 1)[1]
        rows = store.search(method_or_path, k=LIMIT, filter={"path": path})
        if rows:
            match, note = "path", f"No entry for {flt['api_key']}; these are other methods on {path}."
    if not rows:
        return {"ok": True, "found": False, "query": method_or_path, "results": [],
                "message": f"{next(iter(flt.values()))} is not in the knowledge base. Try suggest_missing_api "
                           "or search_knowledge_base."}
    out = {"ok": True, "found": True, "query": method_or_path, "matched_on": match, "results": [_row(r) for r in rows]}
    if note:
        out["note"] = note
    return out


@tool("find_api", parse_docstring=True)
def find_api_tool(method_or_path: str) -> dict:
    """Look up ONE specific API endpoint by its HTTP method and path and return its documentation chunk(s).

    Use ONLY when the user's message itself contains a concrete endpoint, e.g. "what does POST
    /v2/payments/{paymentId}/refunds do?" or "does DELETE /v2/customers/{customerId} exist?". Exact match on the
    documented api_key or path, no fuzzy search; returns found=false when the endpoint is not documented. Never use
    it with a path you guessed or took from a previous result just to double check. For "which API does X" questions
    use search_knowledge_base; for "is there an endpoint for X" use suggest_missing_api; for owners use who_owns.

    Args:
        method_or_path: Either "METHOD /path" (e.g. "POST /v2/checkout") or just "/path" (all methods on that path).
    """
    return find_api(method_or_path)
