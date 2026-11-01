"""Act on chunks the safety scan flagged: release one into the index anyway, or delete its flag.

A flagged chunk is held out of the index at ingest, so it has no vector. Its text is not stored, only an excerpt, so a
release chunks the kept original again and takes the chunk with the same index. If that chunk no longer matches a flag
(the file or the chunking settings changed since), nothing is written and the caller is told to re-index the file.
"""
from __future__ import annotations

from typing import Any

from core.ingest.catalog import find_original
from core.ingest.chunker import split_with_stats
from core.ingest.errors import IngestFileError
from core.ingest.loaders import load_file
from core.ingest.loaders._common import make_doc_id
from core.ingest.metadata import extract_api_metadata, extract_doc_metadata
from core.timeutil import now_ms as _now


class FlagError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def _flag_rows(records: Any, file: str, chunk_index: int) -> list[dict[str, Any]]:
    return [f for f in records.query("ingest_flags") if f["file"] == file and f["chunk_index"] == chunk_index]


def delete_flag(file: str, chunk_index: int, records: Any) -> dict[str, Any]:
    """Drop the flag rows of one chunk. The chunk was never indexed, so the index is untouched."""
    rows = _flag_rows(records, file, chunk_index)
    if not rows:
        raise FlagError("not_found", "That flag is already gone.")
    removed = records.delete_where("ingest_flags", {"file": file, "chunk_index": chunk_index})
    return {"deleted": removed, "file": file, "chunk_index": chunk_index}


def release_flag(file: str, chunk_index: int, records: Any, vector: Any, keyword: Any, embeddings: Any) -> dict[str, Any]:
    """Put one flagged chunk into the index and drop its flag rows (the caller holds the document lock)."""
    if not _flag_rows(records, file, chunk_index):
        raise FlagError("not_found", "That flag is already gone.")
    doc_id = make_doc_id(file)
    doc = records.get("documents", doc_id)
    if doc is None:
        raise FlagError("not_found", "The document of this chunk is not indexed.")
    path = find_original(file, doc.get("last_run_id"), doc.get("sha256"))
    if path is None:
        raise FlagError("no_original", "The original file is not kept, so the chunk cannot be rebuilt. Re-index the file instead.")
    try:
        docs = load_file(path, None)
    except IngestFileError as exc:
        raise FlagError("unreadable", exc.message) from exc
    doc_meta = extract_doc_metadata(docs)
    chunks, _ = split_with_stats(docs)
    chunk = next((c for c in chunks if c.metadata.get("chunk_index") == chunk_index), None)
    if chunk is None:
        raise FlagError("stale", "The file no longer has this chunk. Re-index the file.")
    chunk.metadata.update(run_id=doc.get("last_run_id"), indexed_at=_now(), doc_id=doc_id, source=file)
    chunk.metadata.update({**doc_meta, **extract_api_metadata(chunk)})
    chunk_id = f"{doc_id}:{chunk_index}"
    vectors = embeddings.embed_documents([chunk.page_content])
    vector.upsert_with_vectors([chunk], [chunk_id], vectors)
    keyword.upsert([chunk_id], [chunk.page_content], [chunk.metadata])
    records.update("documents", doc_id, {"chunks": (doc.get("chunks") or 0) + 1})
    records.delete_where("ingest_flags", {"file": file, "chunk_index": chunk_index})
    return {"released": chunk_id, "file": file, "chunk_index": chunk_index}
