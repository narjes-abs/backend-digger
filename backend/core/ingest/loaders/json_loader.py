"""Loader for .json files.

LangChain's JSONLoader needs the `jq` Python package, which is not installed in this project, so this
module uses a small own walker. It groups by size: a node whose flattened text (a header line with its
JSON path, then `relative.path: value` lines for every leaf) fits within the chunk size from settings
becomes ONE Document (`location` = node path); a larger node is split into its children (its own
scalar fields stay together in one Document). Null and empty strings are skipped.
"""

import json
from pathlib import Path

from langchain_core.documents import Document

from core.config import get_settings
from core.ingest.errors import IngestFileError
from core.ingest.loaders._common import base_metadata


def _join(path: str, key: str) -> str:
    return f"{path}.{key}" if path else key


def _children(node):
    if isinstance(node, dict):
        return [(str(k), v) for k, v in node.items()]
    return [(f"[{i}]", v) for i, v in enumerate(node)]


def _leaves(node, rel: str):
    """Flatten all leaf values below `node` into `relative.path: value` lines."""
    if isinstance(node, (dict, list)):
        for key, value in _children(node):
            sub = f"{rel}{key}" if key.startswith("[") else (f"{rel}.{key}" if rel else key)
            yield from _leaves(value, sub)
    elif node is not None and not (isinstance(node, str) and not node.strip()):
        yield f"{rel}: {node}" if rel else str(node)


def _text(node, path: str) -> str:
    return "\n".join([path or "$", *_leaves(node, "")])


def _walk(node, path: str, limit: int):
    """Yield (location, text): the node as one piece if it fits `limit`, else its children."""
    if not isinstance(node, (dict, list)):
        text = _text(node, path)
        if text.strip() and node is not None:
            yield path or "$", text
        return
    text = _text(node, path)
    if len(text) <= limit:
        if len(text.splitlines()) > 1:
            yield path or "$", text
        return
    scalars = {k: v for k, v in _children(node) if not isinstance(v, (dict, list))}
    if scalars:
        own = "\n".join([path or "$", *(f"{k}: {v}" for k, v in scalars.items() if v not in (None, ""))])
        if "\n" in own:
            yield path or "$", own
    for key, value in _children(node):
        if isinstance(value, (dict, list)):
            child = f"{path}{key}" if key.startswith("[") else _join(path, key)
            yield from _walk(value, child, limit)


def load_json(path: Path, root: Path | None = None) -> list[Document]:
    path = Path(path)
    try:
        raw = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise IngestFileError("parse_failed", f"cannot read file: {exc}") from exc
    if not raw.strip():
        raise IngestFileError("empty_file", "file has no text")
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise IngestFileError(
            "parse_failed", f"invalid JSON at line {exc.lineno} column {exc.colno}: {exc.msg}"
        ) from exc
    limit = get_settings().chunk_size
    docs = [
        Document(page_content=text, metadata=base_metadata(path, root, "json", loc))
        for loc, text in _walk(data, "", limit)
    ]
    if not docs:
        raise IngestFileError("empty_file", "JSON has no text fields")
    return docs
