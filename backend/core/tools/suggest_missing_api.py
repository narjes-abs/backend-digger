"""suggest_missing_api: for a feature that may lack an API, show the nearest existing APIs and what stays uncovered.

Retrieval only: nothing is invented. Gap analysis is a plain term check: which content words of the request appear
in none of the near APIs' text.
"""

import re

from langchain_core.tools import tool

from core.config import Settings
from core.retrieval import Stores, search
from core.tools._common import (
    SNIPPET_CHARS,
    default_stores,
    is_weak,
    tool_call,
    top_hits,
)

MAX_NEAR = 5
STRONG_SCORE = 0.6  # one near API this close is enough information on its own
_ENDPOINT = re.compile(r"^(GET|POST|PUT|PATCH|DELETE)\s+(/\S*)$", re.IGNORECASE)
_STOP = frozenset(
    ["a", "an", "the", "to", "of", "for", "and", "or", "in", "on", "at", "by", "with", "from", "into", "as", "is", "are", "be", "can", "could", "should", "would", "will", "do", "does", "did", "i", "we", "you", "it", "its", "this", "that", "these", "those", "my", "our", "your", "their", "me", "us", "need", "needs", "want", "wants", "like", "how", "what", "which", "who", "when", "where", "why", "not", "no", "new", "add", "also", "use", "using", "support", "feature", "api", "endpoint"]
)
_VERSION = re.compile(r"^v\d+$")


def _terms(text: str) -> list[str]:
    words = re.findall(r"[a-z0-9]+", text.lower())
    return list(dict.fromkeys(w for w in words if w not in _STOP and len(w) > 1))


def _stem(word: str) -> str:
    for suffix in ("ing", "ed", "es", "s"):
        if word.endswith(suffix) and len(word) - len(suffix) >= 3:
            return word[: -len(suffix)]
    return word


def _domains(meta: dict) -> set[str]:
    out = {str(meta["team"]).lower()} if meta.get("team") else set()
    for seg in str(meta.get("path", "")).split("/"):
        if seg and not _VERSION.match(seg) and not seg.startswith("{"):
            out.add(seg.lower())
            break
    return out


@tool_call("suggest_missing_api", "near_apis")
def suggest_missing_api(
    feature: str,
    proposed_endpoint: str | None = None,
    stores: Stores | None = None,
    settings: Settings | None = None,
) -> dict:
    report = search(feature, ["hybrid"], k=8, stores=stores or default_stores(), settings=settings)
    near, seen = [], set()
    for h in top_hits(report):
        key = h.metadata.get("api_key")
        if not key or key in seen:
            continue
        seen.add(key)
        near.append({"id": h.id, "api_key": key, "source": h.source, "location": h.location, "team": h.metadata.get("team"),
                     "score": round(h.score, 3), "weak": is_weak(h), "snippet": h.snippet[:SNIPPET_CHARS],
                     "_domains": _domains(h.metadata)})
        if len(near) == MAX_NEAR:
            break
    covered_text = " ".join(f"{n['api_key']} {n['snippet']}" for n in near).lower()
    covered_stems = {_stem(w) for w in re.findall(r"[a-z0-9]+", covered_text)}
    terms = _terms(feature)
    covered = [t for t in terms if _stem(t) in covered_stems]
    missing = [t for t in terms if _stem(t) not in covered_stems]
    strong = [n for n in near if not n["weak"]]
    shared = set.intersection(*(n["_domains"] for n in strong[:3])) if strong else set()
    for n in near:
        del n["_domains"]
    enough = len(strong) >= 2 or any(n["score"] >= STRONG_SCORE for n in strong)
    m = _ENDPOINT.match((proposed_endpoint or "").strip())
    proposal = {"method": m.group(1).upper(), "path": m.group(2)} if m and enough else None
    return {
        "ok": True,
        "feature": feature,
        "near_apis": near,
        "covered_terms": covered,
        "missing_terms": missing,
        "shared_domain": sorted(shared),
        "enough_info": enough,
        "proposal": proposal,
        "note": "Nearest existing APIs only; no endpoint is invented. missing_terms are words of the request that "
                "no near API mentions: they are the likely gap.",
    }


@tool("suggest_missing_api", parse_docstring=True)
def suggest_missing_api_tool(feature: str, proposed_endpoint: str | None = None) -> dict:
    """Judge whether an existing API covers a feature, and what is missing, without inventing endpoints.

    Use for "is there an endpoint / API for X?" (e.g. "is there an endpoint that sends push notifications?") and for
    "which APIs would feature X need, what is missing?", i.e. when the answer may be partly or fully missing. Prefer
    it over search_knowledge_base for these existence questions. Not for plain "how does X work" lookups, and not
    for requests to perform an action (such as deleting an account). Returns the nearest existing APIs (api_key, source, score, weak flag), covered_terms and missing_terms
    (words of the request that no near API mentions = the likely gap), and enough_info (true when at least two near
    APIs are strong matches, or one scores 0.6 or more). If enough_info is false, say what is uncertain and ask a
    clarifying question instead of proposing endpoints. Only existing APIs may be named as existing. To propose a
    NEW endpoint, pass it as proposed_endpoint: it is shown to the user as a suggestion (never as existing) and is
    only accepted (proposal is not null) when enough_info is true.

    Args:
        feature: The feature or need in plain words, e.g. "refund to a saved card with instant payout".
        proposed_endpoint: Optional. A new endpoint you propose for the gap, as "METHOD /path", e.g. "POST /v2/payouts".
    """
    return suggest_missing_api(feature, proposed_endpoint)
