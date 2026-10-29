"""Tool results -> contract `source` and `result` events.

The tools return compact hits (chunk id, score, weak flag). This module looks the chunks up by id in the keyword
store, reads what they really say (metadata + text) and builds one `ResultData` per distinct API and source group.
Nothing is invented: a field the chunk does not state stays empty (`request`/`responses` only when the text has them).
"""

import hashlib
import re
from typing import Any

from core.contracts.chat_events import (
    BodySpec,
    Evidence,
    FieldSpec,
    HeaderSpec,
    RequestSpec,
    ResponseSpec,
    ResultData,
    SourceData,
    Suggestion,
)

MAX_RESULTS = 10  # per answer
MAX_PER_CHUNK = 4  # APIs taken from one chunk that lists several
MAX_EVIDENCE = 5
SNIPPET = 240

_JSON_TYPES = {"json"}
_PLATFORMS = {"web": "web", "mobile": "mobile", "ios": "mobile", "android": "mobile"}
_DEPRECATED = re.compile(r"(?<!\bnot )(?<!\bnon-)\bdeprecated\b", re.IGNORECASE)
_RESPONSE = re.compile(r"(?:^|\.)responses\.(\d{3})\.description$")
_PARAM = re.compile(r"(?:^|\.)parameters\[(\d+)\]\.(name|in|required)$")
_BODY = re.compile(r"(?:^|\.)requestBody\.content\.([\w.+-]+/[\w+-]+(?:\.(?!schema\b|examples?\b)[\w+-]+)*)\.")
_PM_HEADER = re.compile(r"(?:^|\.)request\.header\[(\d+)\]\.(key|value)$")
_DOC_REQUEST = re.compile(r"^\s*[-*]?\s*Request (headers|query|body)(?: \(([\w.+/-]+)\))?:\s*(.+)$", re.IGNORECASE)
_DOC_RESPONSE = re.compile(r"^\s*[-*]?\s*Response (\d{3}):\s*(.+)$", re.IGNORECASE)
_DOC_ITEM = re.compile(r"`([^`]+)`\s*(?:\(([^)]*)\))?")


def parse_doc_spec(text: str, api_key: str) -> tuple[RequestSpec | None, list[ResponseSpec] | None]:
    """Request and responses from a prose document, only when a heading or list item names the API and lists them under it:
    `- Request headers: `Name` (required); ...`, `- Request query: `name` (string, optional); ...`,
    `- Request body (application/json): `field` (type, required); ...`, `- Response 201: description`."""
    lines = text.splitlines()
    for i, first in enumerate(lines):
        if api_key not in " ".join(first.split()):
            continue
        request, responses = _doc_block(lines, i)
        if request or responses:
            return request, responses
    return None, None


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip())


def _doc_block(lines: list[str], start: int) -> tuple[RequestSpec | None, list[ResponseSpec] | None]:
    """The Request/Response lines that belong to the line naming the API: everything under a heading up to the
    next heading, or the deeper-indented lines under a list item."""
    is_heading = lines[start].lstrip().startswith("#")
    base = _indent(lines[start])
    headers: list[HeaderSpec] = []
    query: list[FieldSpec] = []
    body: BodySpec | None = None
    responses: list[ResponseSpec] = []
    for line in lines[start + 1:]:
        if line.lstrip().startswith("#") or (not is_heading and line.strip() and _indent(line) <= base):
            break
        if m := _DOC_RESPONSE.match(line):
            responses.append(ResponseSpec(status=int(m.group(1)), description=m.group(2).strip()))
        elif m := _DOC_REQUEST.match(line):
            kind, content_type, rest = m.group(1).lower(), m.group(2), m.group(3)
            items = [(n, [w.strip().lower() for w in (d or "").split(",") if w.strip()]) for n, d in _DOC_ITEM.findall(rest)]
            if kind == "headers":
                headers += [HeaderSpec(name=n, required="required" in w) for n, w in items]
            elif kind == "query":
                query += [FieldSpec(name=n, type=next((x for x in w if x not in ("required", "optional")), "string"),
                                    required="required" in w) for n, w in items]
            else:
                fields = [FieldSpec(name=n, type=next((x for x in w if x not in ("required", "optional")), "string"),
                                    required="required" in w) for n, w in items]
                body = BodySpec(content_type=content_type or "application/json", fields=fields or None)
    request = RequestSpec(headers=headers, query=query or None, body=body) if (headers or query or body) else None
    return request, (responses or None)


def result_id(group: str, api_key: str) -> str:
    """Stable id of one API in one source group: the same API found again in a session keeps its id."""
    return "r_" + hashlib.sha1(f"{group}|{api_key}".encode()).hexdigest()[:8]


def group_of(meta: dict[str, Any]) -> str:
    return "swagger_postman" if meta.get("type") in _JSON_TYPES else "docs"


def _split_api(api_key: str) -> tuple[str, str]:
    method, _, path = api_key.partition(" ")
    return (method, path) if path else ("", api_key)


def _lines(text: str) -> list[tuple[str, str]]:
    out = []
    for line in text.splitlines():
        key, sep, value = line.partition(": ")
        if sep and key and " " not in key:
            out.append((key, value.strip()))
    return out


def _title(text: str, api_key: str, single: bool) -> str:
    """The summary line of a one-API chunk, else the line that names the API, else the key itself."""
    for key, value in _lines(text) if single else []:
        if key.split(".")[-1] == "summary" and value:
            return value[:100]
    for line in text.splitlines():
        if api_key in line:
            cleaned = re.sub(r"[`*#]", "", line).strip(" -0123456789.")
            return cleaned[:100] or api_key
    return api_key


def _status(meta: dict[str, Any], text: str, api_key: str) -> str:
    """deprecated when the chunk's own metadata says so (single-API chunk) or a line naming the API does."""
    if meta.get("api_key") == api_key:
        return "deprecated" if meta.get("status") == "deprecated" else "active"
    named = [ln for ln in text.splitlines() if api_key in ln]
    return "deprecated" if any(_DEPRECATED.search(ln) for ln in named) else "active"


def _platforms(meta: dict[str, Any]) -> list[str]:
    raw = [p.strip().lower() for p in str(meta.get("platforms") or "").split(",") if p.strip()]
    return list(dict.fromkeys(_PLATFORMS[p] for p in raw if p in _PLATFORMS))


def parse_spec(text: str) -> tuple[RequestSpec | None, list[ResponseSpec] | None]:
    """Request headers/query/body type and responses, only when the chunk text states them (OpenAPI node lines
    such as `post.responses.201.description: ...`, Postman `request.header[0].key`)."""
    params: dict[str, dict[str, str]] = {}
    headers: dict[str, dict[str, str]] = {}
    responses: list[ResponseSpec] = []
    content_type = None
    for key, value in _lines(text):
        if m := _RESPONSE.search(key):
            responses.append(ResponseSpec(status=int(m.group(1)), description=value))
        elif m := _PARAM.search(key):
            params.setdefault(key[: m.start(1)] + m.group(1), {})[m.group(2)] = value
        elif m := _PM_HEADER.search(key):
            headers.setdefault(key[: m.start(1)] + m.group(1), {})[m.group(2)] = value
        elif (m := _BODY.search(key)) and not content_type:
            content_type = m.group(1)
    header_specs = [HeaderSpec(name=p["name"], required=p.get("required", "").lower() == "true")
                    for p in params.values() if p.get("in") == "header" and p.get("name")]
    header_specs += [HeaderSpec(name=h["key"], required=True, example=h.get("value")) for h in headers.values()
                     if h.get("key")]
    query = [FieldSpec(name=p["name"], type="string", required=p.get("required", "").lower() == "true")
             for p in params.values() if p.get("in") == "query" and p.get("name")]
    body = BodySpec(content_type=content_type) if content_type else None
    request = RequestSpec(headers=header_specs, query=query or None, body=body) if (header_specs or query or body) else None
    return request, (responses or None)


def _evidence(meta: dict[str, Any], text: str) -> Evidence:
    return Evidence(kind="spec" if meta.get("type") in _JSON_TYPES else "chunk", source=str(meta.get("source", "")),
                    location=str(meta.get("location", "")), snippet=" ".join(text.split())[:SNIPPET])


def refs_from_tool(name: str, result: dict[str, Any]) -> list[dict[str, Any]]:
    """Chunk references (id, score, weak, source, location, snippet, why) found in one tool result."""
    refs: list[dict[str, Any]] = []
    if name == "search_knowledge_base":
        why = f'Retrieved by searching for "{result.get("query", "")}"'
        items = result.get("results") or []
    elif name == "find_api":
        why, items = "Exact match on the documented endpoint", [{**r, "score": 1.0, "weak": False} for r in result.get("results") or []]
    elif name == "who_owns":
        why = "Evidence for the owning team"
        items = [e for t in result.get("teams") or [] for e in t.get("evidence") or []]
    elif name == "suggest_missing_api":
        why, items = "Nearest existing API for the requested feature", result.get("near_apis") or []
    else:
        return refs
    for it in items:
        if isinstance(it, dict) and it.get("id"):
            refs.append({**it, "why": why})
    return refs


def source_events(refs: list[dict[str, Any]], seen: set[str]) -> list[SourceData]:
    out = []
    for r in refs:
        if r["id"] in seen:
            continue
        seen.add(r["id"])
        out.append(SourceData(id=str(r["id"]), title=str(r.get("source") or "unknown"), location=str(r.get("location") or ""),
                              snippet=str(r.get("snippet") or ""), score=float(r.get("score") or 0.0)))
    return out


def build_results(refs: list[dict[str, Any]], chunks: dict[str, tuple[str, dict[str, Any]]], limit: int = MAX_RESULTS) -> list[ResultData]:
    """One ResultData per (api_key, group), best score first as found; weak hits and unknown chunks give none."""
    merged: dict[tuple[str, str], dict[str, Any]] = {}
    for r in refs:
        if r.get("weak") or r["id"] not in chunks:
            continue
        text, meta = chunks[r["id"]]
        keys = [meta["api_key"]] if meta.get("api_key") else [a for a in str(meta.get("apis_mentioned") or "").split(",") if a]
        for api_key in keys[:MAX_PER_CHUNK]:
            group = group_of(meta)
            m = merged.setdefault((api_key, group), {"score": 0.0, "evidence": [], "team": None, "status": "active",
                                                     "platforms": [], "why": r["why"], "title": None, "text": "", "meta": meta})
            m["score"] = max(m["score"], float(r.get("score") or 0.0))
            ev = _evidence(meta, text)
            if ev not in m["evidence"] and len(m["evidence"]) < MAX_EVIDENCE:
                m["evidence"].append(ev)
            m["team"] = m["team"] or meta.get("team")
            if _status(meta, text, api_key) == "deprecated":
                m["status"] = "deprecated"
            m["platforms"] = list(dict.fromkeys([*m["platforms"], *_platforms(meta)]))
            if meta.get("api_key") == api_key or not m["text"]:
                m["text"] = text
            m.setdefault("texts", []).append(text)
            m["title"] = m["title"] or _title(text, api_key, meta.get("api_key") == api_key)
    out: list[ResultData] = []
    for (api_key, group), m in list(merged.items())[:limit]:
        method, path = _split_api(api_key)
        if m["meta"].get("api_key") == api_key:
            request, responses = parse_spec(m["text"])
        else:
            request, responses = None, None
            for t in m["texts"]:
                request, responses = parse_doc_spec(t, api_key)
                if request or responses:
                    break
        src = m["evidence"][0].source if m["evidence"] else "the knowledge base"
        reason = f'{m["why"]}; found in {src}' + (f" ({len(m['evidence'])} passages)" if len(m["evidence"]) > 1 else "")
        out.append(ResultData(id=result_id(group, api_key), api_key=api_key, group=group, method=method, path=path,
                              title=m["title"] or api_key, score=round(min(1.0, m["score"]), 3), match_reason=reason,
                              team=str(m["team"]) if m["team"] else None, status=m["status"], platforms=m["platforms"],
                              evidence=m["evidence"], request=request, responses=responses))
    _mark_conflicts(out)
    return out


def _mark_conflicts(results: list[ResultData]) -> None:
    by_key: dict[str, list[ResultData]] = {}
    for r in results:
        by_key.setdefault(r.api_key, []).append(r)
    for key, same in by_key.items():
        if len({r.status for r in same}) > 1:
            text = "; ".join(f"{r.status} in {r.group}" for r in same)
            for r in same:
                r.conflict = f"Sources disagree on {key}: {text}."


def suggested_result(feature: str, tool_result: dict[str, Any], near: list[ResultData]) -> ResultData | None:
    """A `suggested` result for an accepted proposal (tool result `proposal`, only present when enough_info)."""
    prop = tool_result.get("proposal")
    if not tool_result.get("enough_info") or not prop:
        return None
    api_key = f'{prop["method"]} {prop["path"]}'
    missing = tool_result.get("missing_terms") or []
    covered = tool_result.get("covered_terms") or []
    why = (f"Existing APIs cover {', '.join(covered) or 'part of this'}; none mentions {', '.join(missing)}."
           if missing else "Existing APIs are close, but none covers this request exactly.")
    return ResultData(
        id=result_id("suggested", api_key), api_key=api_key, group="suggested", method=prop["method"], path=prop["path"],
        title=feature[:100], score=max((r.score for r in near), default=0.0),
        match_reason="Suggested by the assistant: not an existing API.", status="active", platforms=[],
        evidence=[e for r in near[:3] for e in r.evidence[:1]],
        suggestion=Suggestion(enough_info=True, why=why, near=[r.id for r in near]),
    )
