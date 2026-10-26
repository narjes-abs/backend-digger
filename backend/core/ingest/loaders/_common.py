"""Helpers shared by the loaders: relative source name and stable document id."""

import hashlib
from pathlib import Path


def source_name(path: Path, root: Path | None) -> str:
    """File name relative to the ingest root (posix style); just the name without a root."""
    path = Path(path)
    if root is not None:
        try:
            return path.resolve().relative_to(Path(root).resolve()).as_posix()
        except ValueError:
            pass
    return path.name


def make_doc_id(source: str) -> str:
    """Stable id: first 16 hex chars of the SHA-256 of the relative source path."""
    return hashlib.sha256(source.encode("utf-8")).hexdigest()[:16]


def base_metadata(path: Path, root: Path | None, type_: str, location: str) -> dict:
    source = source_name(path, root)
    return {"doc_id": make_doc_id(source), "source": source, "type": type_, "location": location}
