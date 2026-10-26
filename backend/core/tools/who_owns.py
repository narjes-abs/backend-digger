"""who_owns: the owning team of an API or topic, read from chunk metadata `team` (never guessed)."""

from langchain_core.tools import tool

from core.config import Settings
from core.retrieval import Stores, search
from core.retrieval.keyword import exact_api_filter
from core.tools._common import (
    SNIPPET_CHARS,
    default_stores,
    is_weak,
    keyword_store,
    tool_call,
    top_hits,
)

EVIDENCE_PER_TEAM = 3


@tool_call("who_owns", "teams")
def who_owns(api_or_topic: str, stores: Stores | None = None, settings: Settings | None = None) -> dict:
    rows: list[dict] = []
    flt = exact_api_filter(api_or_topic)
    if flt:  # an exact API: its own chunk is the best evidence, then chunks that mention it (team docs)
        store = keyword_store(stores)
        found = store.search(api_or_topic, k=5, filter=flt)
        if "api_key" in flt:
            seen = {r[0] for r in found}
            found += [r for r in store.by_mention(flt["api_key"], limit=EVIDENCE_PER_TEAM * 3) if r[0] not in seen]
        for id_, text, meta, _ in found:
            rows.append({"id": id_, "team": meta.get("team"), "source": meta.get("source", ""),
                         "location": meta.get("location", ""), "api_key": meta.get("api_key") or flt.get("api_key"),
                         "weak": False, "score": 1.0, "snippet": text[:SNIPPET_CHARS]})
    if not any(r["team"] for r in rows):
        report = search(api_or_topic, ["hybrid"], k=8, stores=stores or default_stores(), settings=settings)
        for h in top_hits(report):
            rows.append({"id": h.id, "team": h.metadata.get("team"), "source": h.source, "location": h.location,
                         "api_key": h.metadata.get("api_key"), "weak": is_weak(h), "score": round(h.score, 3),
                         "snippet": h.snippet[:SNIPPET_CHARS]})
    teams: dict[str, dict] = {}
    for r in rows:
        if not r["team"]:
            continue
        t = teams.setdefault(str(r["team"]), {"team": str(r["team"]), "mentions": 0, "strong": 0, "evidence": []})
        t["mentions"] += 1
        t["strong"] += 0 if r["weak"] else 1
        if len(t["evidence"]) < EVIDENCE_PER_TEAM:
            t["evidence"].append({k: r[k] for k in ("id", "source", "location", "api_key", "weak", "score", "snippet")})
    ordered = sorted(teams.values(), key=lambda t: (-t["strong"], -t["mentions"]))
    out = {"ok": True, "query": api_or_topic, "teams": ordered}
    if not ordered:
        out["message"] = "No team is recorded for this in the knowledge base."
    return out


@tool("who_owns", parse_docstring=True)
def who_owns_tool(api_or_topic: str) -> dict:
    """Find which team owns an API or a topic, from the owner recorded in the documentation.

    Use only when the user asks who owns / maintains / is responsible for / should be paged or contacted about
    something. Do not call it to add an owner nobody asked for. Returns the team name(s) with the
    passages (source, location, api_key) that state it; teams backed by most strong evidence come first. If no team
    is recorded the list is empty: say the owner is unknown, never guess one.

    Args:
        api_or_topic: An endpoint ("POST /v2/refunds", "/v2/refunds") or a topic ("refunds", "saved cards").
    """
    return who_owns(api_or_topic)
