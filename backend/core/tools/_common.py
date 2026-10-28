"""Shared helpers for the domain tools: compact hit dicts, safe-call + logging decorator, default stores."""

import functools
import time
from collections.abc import Callable
from typing import Any

from core.logs import get_logger, log_event
from core.retrieval import SearchReport, Stores
from core.retrieval.search import Hit
from core.storage import SQLiteKeywordStore

SNIPPET_CHARS = 200
FULL_TEXT_HITS = 3  # the strongest hits whose whole chunk the model reads (the rest keep their snippet)
FULL_TEXT_CHARS = 1500  # per chunk, so one long chunk cannot fill the context

_default: Stores | None = None


def default_stores() -> Stores:
    """Real stores (Chroma + SQLite FTS5) with OpenRouter embeddings; built once, on first use."""
    global _default
    if _default is None:
        from core.ingest.embedder import make_embeddings
        from core.storage import ChromaVectorStore

        _default = Stores(ChromaVectorStore(make_embeddings()), SQLiteKeywordStore())
    return _default


def set_default_stores(stores: Stores | None) -> None:
    """Make the tools use these stores (the API process shares its own, so Chroma opens once per process)."""
    global _default
    _default = stores


def keyword_store(stores: Stores | None) -> SQLiteKeywordStore:
    """Keyword store of `stores`, or the default one (needs no embeddings, so no API key)."""
    if stores is not None:
        return stores.keyword
    return _default.keyword if _default is not None else SQLiteKeywordStore()


def is_weak(hit: Hit) -> bool:
    """Weak = semantic cosine below MIN_SIMILARITY, or a hybrid hit that only the keyword side found
    (BM25 ORs the words, so a lone shared word is not evidence) and that is not an exact API match."""
    if hit.weak:
        return True
    return bool(hit.contributions) and "semantic" not in hit.contributions and not hit.exact_match


def compact_hit(hit: Hit) -> dict[str, Any]:
    meta = hit.metadata
    return {
        "id": hit.id,
        "source": hit.source,
        "location": hit.location,
        "api_key": meta.get("api_key"),
        "team": meta.get("team"),
        "score": round(hit.score, 3),
        "weak": is_weak(hit),
        "snippet": hit.snippet[:SNIPPET_CHARS],
    }


def top_hits(report: SearchReport) -> list[Hit]:
    """Hits of the single mode a tool asked for."""
    return report.hits[report.modes[0]]


def tool_call(name: str, count_key: str) -> Callable[[Callable[..., dict]], Callable[..., dict]]:
    """Wrap a pure tool function: any exception becomes {"ok": False, "error": ...}; every call is logged to the
    agent log with tool name, milliseconds and the number of items under `count_key`."""

    def deco(fn: Callable[..., dict]) -> Callable[..., dict]:
        @functools.wraps(fn)
        def wrapper(*args: Any, **kwargs: Any) -> dict:
            t0 = time.perf_counter()
            try:
                out = fn(*args, **kwargs)
            except Exception as exc:  # noqa: BLE001  the agent must get a readable message, not a traceback
                out = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
            ms = round((time.perf_counter() - t0) * 1000)
            count = len(out.get(count_key) or []) if out.get("ok") else 0
            log_event(get_logger("agent"), "INFO" if out.get("ok") else "WARN", "tool call",
                      tool=name, ms=ms, results=count, ok=out.get("ok", False))
            return out

        return wrapper

    return deco


def for_model(name: str, result: dict[str, Any]) -> dict[str, Any]:
    """Corrective RAG grading: the tool result as the model should read it, with weak hits left out (the `weak` flag
    the tools compute: semantic cosine below `min_similarity`, or a keyword-only hybrid hit). When nothing strong is
    left, the tool's own empty shape: `no_good_match` for search, no teams for who_owns, no near APIs for
    suggest_missing_api. `find_api` matches are exact, never weak. The full result is not changed (the chat stream
    still sends every hit as `source` / `tool_result`)."""
    if not isinstance(result, dict) or result.get("ok") is False:
        return result
    if name == "search_knowledge_base":
        items = [h for h in result.get("results") or [] if not (isinstance(h, dict) and h.get("weak"))]
        dropped = len(result.get("results") or []) - len(items)
        if not dropped:
            return result
        return {**result, "results": items, "no_good_match": bool(result.get("no_good_match")) or not items,
                "weak_dropped": dropped}
    if name == "who_owns":
        teams, dropped, changed = [], 0, False
        for t in result.get("teams") or []:
            evidence = [e for e in t.get("evidence") or [] if not e.get("weak")]
            dropped += len(t.get("evidence") or []) - len(evidence)
            strong = int(t.get("strong", len(evidence)) or 0)
            mentions = int(t.get("mentions", strong) or 0)
            if strong or evidence:  # a team backed only by weak passages is left out
                # weak mentions are dropped too, so the counts match what the model reads (evidence is capped, so a
                # team can have strong passages that are not in its listed evidence: it stays)
                teams.append({**t, "evidence": evidence, "strong": max(strong, len(evidence)),
                              "mentions": max(strong, len(evidence))})
                changed = changed or mentions != teams[-1]["mentions"] or strong != teams[-1]["strong"]
        if not dropped and not changed and len(teams) == len(result.get("teams") or []):
            return result
        out = {**result, "teams": teams, "weak_dropped": dropped}
        if not teams:
            out["message"] = "No team is recorded for this in the knowledge base."
        return out
    if name == "suggest_missing_api":
        near = [n for n in result.get("near_apis") or [] if not n.get("weak")]
        dropped = len(result.get("near_apis") or []) - len(near)
        if not dropped:
            return result
        out = {**result, "near_apis": near, "weak_dropped": dropped}
        if not near:  # as the tool says with no near API: nothing covered, every term missing
            out["covered_terms"] = []
            out["missing_terms"] = list(dict.fromkeys([*(result.get("covered_terms") or []),
                                                       *(result.get("missing_terms") or [])]))
        return out
    return result


def with_full_text(name: str, result: dict[str, Any], keyword: Any = None) -> dict[str, Any]:
    """The tool result as the model should read it: the strongest hits carry their whole chunk text (up to
    FULL_TEXT_CHARS) instead of the 200-character snippet, so an answer that sits past the cut (the fifth team of a
    list) is readable. Hits the store does not know keep their snippet. The input is not changed; the chat stream,
    `source` events and evaluation keep reading the full result."""
    if not isinstance(result, dict) or result.get("ok") is False or name not in ("search_knowledge_base", "who_owns"):
        return result
    if name == "search_knowledge_base":
        groups = [result.get("results") or []]
    else:
        groups = [t.get("evidence") or [] for t in result.get("teams") or []]
    hits = [h for g in groups for h in g if isinstance(h, dict) and h.get("id") and not h.get("weak")][:FULL_TEXT_HITS]
    if not hits:
        return result
    try:
        chunks = keyword_store(keyword).get_many([h["id"] for h in hits])
    except Exception as exc:  # noqa: BLE001  no readable store: the model keeps the snippets
        get_logger("agent").warning("full text lookup failed: %s: %s", type(exc).__name__, exc)
        return result
    full = {h["id"]: " ".join(chunks[h["id"]][0].split())[:FULL_TEXT_CHARS] for h in hits if h["id"] in chunks}
    if not full:
        return result

    def widen(h: Any) -> Any:
        return {**h, "snippet": full[h["id"]]} if isinstance(h, dict) and h.get("id") in full else h

    if name == "search_knowledge_base":
        return {**result, "results": [widen(h) for h in result.get("results") or []]}
    return {**result, "teams": [{**t, "evidence": [widen(e) for e in t.get("evidence") or []]} for t in result.get("teams") or []]}
