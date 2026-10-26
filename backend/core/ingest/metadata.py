"""Extract API metadata from what a chunk actually contains. Nothing is guessed; a missing fact means an absent key.

`extract_api_metadata(doc) -> dict` returns only the keys it could read:

- `method` (GET, POST, ...), `path` (/v2/refunds) and `api_key` ("POST /v2/refunds"): from an OpenAPI node location
  (`paths./v2/x.post`, or a path node with exactly one `get.`/`post.` field prefix) or a Postman `request.method` +
  `request.url.raw` pair. A chunk that holds several APIs gets no `api_key`/`method` (it would be a guess).
- `team`: `x-team` field, or a text line "Owner team: X".
- `status`: "deprecated" (`deprecated: true`, or the word "deprecated" not preceded by "not"/"non-"), "active"
  only when a field says `deprecated: false`.
- `platforms`, `tags`: `x-platforms[n]` / `tags[n]` fields; `platforms` also from a short text line
  "Platforms: web, mobile (iOS, Android)".
- `apis_mentioned`: every `METHOD /path` pattern in the text, plus the structured APIs above, in order, no duplicates.

Chroma and the keyword store only take scalar metadata, so every list is joined with "," (no spaces), e.g.
`tags="refunds,payments"`. Split on "," to read it back.
"""

import re

from langchain_core.documents import Document

_METHODS = ("get", "put", "post", "delete", "patch", "head", "options")
_M = "|".join(m.upper() for m in _METHODS)
_API_RE = re.compile(rf"\b({_M})\s+(/[^\s`'\"<>,;)\]|]*)")
_LOC_RE = re.compile(rf"^paths\.(?P<path>/.*?)(?:\.(?P<method>{'|'.join(_METHODS)}))?$")
_LINE_RE = re.compile(r"^(?P<key>[^\s:][^:\n]*?): (?P<value>.*)$")
_TEAM_RE = re.compile(r"owner team\s*:\s*\**\s*([^\n*(.]+?)\s*\**\s*(?:\(|\.|\*|$)", re.IGNORECASE | re.MULTILINE)
_PLATFORMS_RE = re.compile(r"\bplatforms?\s*:\s*([^\n]+)", re.IGNORECASE)
_DEPRECATED_RE = re.compile(r"(?<!\bnot )(?<!\bnon-)(?<!\bnon )\bdeprecated\b", re.IGNORECASE)
_TRUE = {"true", "yes"}
_FALSE = {"false", "no"}


def _clean_path(raw: str) -> str:
    path = re.sub(r"^\{\{[^}]*\}\}", "", raw)  # Postman {{baseUrl}} prefix
    path = re.split(r"[?#]", path, maxsplit=1)[0]
    return path.rstrip(".").rstrip("/") or "/"


def _lines(text: str) -> list[tuple[str, str]]:
    out = []
    for line in text.splitlines():
        m = _LINE_RE.match(line)
        if m:
            out.append((m.group("key"), m.group("value").strip()))
    return out


def _structured_apis(location: str, pairs: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """(METHOD, path) for every API the JSON node shows: OpenAPI by location, Postman by method/url fields."""
    apis: list[tuple[str, str]] = []
    m = _LOC_RE.match(location or "")
    if m:
        path = m.group("path")
        if m.group("method"):
            apis.append((m.group("method").upper(), path))
        else:
            used = {k.split(".", 1)[0] for k, _ in pairs if "." in k and k.split(".", 1)[0] in _METHODS}
            apis.extend((meth.upper(), path) for meth in _METHODS if meth in used)
            if not apis:
                apis.append(("", path))
        return apis
    methods: dict[str, str] = {}
    for key, value in pairs:
        if key == "request.method" or key.endswith(".request.method"):
            methods[key[: -len("method")]] = value.upper()
    for key, value in pairs:
        if key.endswith(("request.url.raw", "request.url")):
            prefix = key[: key.rindex("url")]
            if methods.get(prefix) in {m.upper() for m in _METHODS}:
                apis.append((methods[prefix], _clean_path(value)))
    return apis


def _field(pairs: list[tuple[str, str]], name: str) -> str | None:
    for key, value in pairs:
        if key == name or key.endswith("." + name):
            return value
    return None


def _list_field(pairs: list[tuple[str, str]], name: str) -> list[str]:
    pat = re.compile(rf"(?:^|\.){re.escape(name)}\[\d+\]$")
    return [v for k, v in pairs if pat.search(k) and v]


def _text_platforms(text: str) -> list[str]:
    m = _PLATFORMS_RE.search(text)
    if not m:
        return []
    segment = re.split(r"\.(?:\s|$)", m.group(1), maxsplit=1)[0]
    tokens = [t.strip() for t in re.split(r",|/|\band\b|[()]", segment) if t.strip()]
    if not tokens or any(len(t.split()) > 2 for t in tokens):
        return []  # a sentence, not a list of platforms
    return tokens


def extract_api_metadata(doc: Document) -> dict:
    text = doc.page_content
    meta = doc.metadata or {}
    is_json = meta.get("type") == "json"
    pairs = _lines(text) if is_json else []
    found: dict[str, str] = {}

    apis = _structured_apis(str(meta.get("location", "")), pairs) if is_json else []
    full = [(m, p) for m, p in apis if m]
    if apis and len({p for _, p in apis}) == 1:
        found["path"] = apis[0][1]
    if len(apis) == 1 and apis[0][0]:
        found["method"], found["api_key"] = apis[0][0], f"{apis[0][0]} {apis[0][1]}"

    team = _field(pairs, "x-team") if is_json else None
    if not team:
        m = _TEAM_RE.search(text)
        team = m.group(1).strip() if m else None
    if team:
        found["team"] = team

    deprecated = (_field(pairs, "deprecated") or "").lower() if is_json else ""
    if deprecated in _FALSE:
        found["status"] = "active"  # the field says so explicitly
    elif deprecated in _TRUE or _DEPRECATED_RE.search(text):
        found["status"] = "deprecated"

    platforms = _list_field(pairs, "x-platforms") or _text_platforms(text)
    if platforms:
        found["platforms"] = ",".join(platforms)
    tags = _list_field(pairs, "tags")
    if tags:
        found["tags"] = ",".join(tags)

    mentioned: list[str] = []
    for meth, path in [*_API_RE.findall(text), *full]:
        api = f"{meth} {_clean_path(path) if path.startswith('{{') else path.rstrip('.')}"
        if api not in mentioned:
            mentioned.append(api)
    if mentioned:
        found["apis_mentioned"] = ",".join(mentioned)
    return found


def extract_doc_metadata(docs: list[Document]) -> dict:
    """Facts stated for the whole file (`team`, `platforms`), read from the loaded Documents before splitting.

    Text files: "Owner team: X" / "Platforms: ..." anywhere in the file (first one wins). JSON: only the
    top-level `info` node (`info.x-team`, `info.x-platforms`); an operation's own `x-team` stays on its chunks.
    The pipeline copies these to every chunk; chunk-level extraction wins on conflict.
    """
    found: dict = {}
    for d in docs:
        meta = d.metadata or {}
        if meta.get("type") == "json":
            if str(meta.get("location", "")) != "info" and not str(meta.get("location", "")).startswith("info."):
                continue
            pairs = _lines(d.page_content)
            team, platforms = _field(pairs, "x-team"), _list_field(pairs, "x-platforms")
        else:
            m = _TEAM_RE.search(d.page_content)
            team, platforms = (m.group(1).strip() if m else None), _text_platforms(d.page_content)
        if team and "team" not in found:
            found["team"] = team
        if platforms and "platforms" not in found:
            found["platforms"] = ",".join(platforms)
    return found
