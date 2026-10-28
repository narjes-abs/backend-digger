"""What is in the knowledge base, read from the records: documents, sources, originals, removal.

A *source* groups documents by the name of the run that last indexed them ("Uploaded files" for uploads, the
`--name` of a command-line run). A document is *stale* when it was indexed more than `stale_days` ago.
The API only passes these functions through.
"""

import hashlib
import re
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from core.config import get_settings
from core.ingest.quarantine import name_variants
from core.storage import ChromaVectorStore, SQLiteKeywordStore, SQLiteRecordStore
from core.timeutil import parse_time

DEFAULT_SOURCE = "Uploaded files"
SOURCE_KIND = "file_upload"
DOC_STATUSES = ("indexed", "indexing", "failed", "stale")
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")




def valid_doc_id(doc_id: str) -> bool:
    return bool(_ID_RE.match(doc_id))


def source_id(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "source"


def _run_names(records: SQLiteRecordStore) -> dict[str, str]:
    return {r["run_id"]: r["name"] or DEFAULT_SOURCE for r in records.query("ingest_runs")}


def list_documents(
    records: SQLiteRecordStore,
    status: str | None = None,
    active_files: Iterable[str] = (),
    now: datetime | None = None,
) -> list[dict[str, Any]]:
    """Document rows: id, name, source, source_id, type, size, chunks, status, updated_at, failed_at, error, last_run_id."""
    if status is not None and status not in DOC_STATUSES:
        raise ValueError(f"unknown status '{status}' (use one of: {', '.join(DOC_STATUSES)})")
    now = now or datetime.now(UTC)
    limit = now - timedelta(days=get_settings().stale_days)
    active = set(active_files)
    names = _run_names(records)
    failed_at = {(e["run_id"], e["file"]): e["at"] for e in records.query("ingest_errors", order_by="at ASC")}
    out = []
    for d in records.query("documents", order_by="indexed_at DESC"):
        at = parse_time(d.get("indexed_at"))
        state = d["status"] or "indexed"
        if d["source"] in active:
            state = "indexing"
        elif state == "indexed" and at is not None and at < limit:
            state = "stale"
        source = names.get(d.get("last_run_id") or "", DEFAULT_SOURCE)
        out.append({
            "id": d["doc_id"], "name": d["source"], "source": source, "source_id": source_id(source),
            "type": d.get("type"), "size": d.get("size"), "chunks": d.get("chunks") or 0, "status": state,
            "updated_at": d.get("indexed_at"), "error": d.get("error_code") if state == "failed" else None,
            "last_run_id": d.get("last_run_id"),
            # a failed file has no index date; its failure time is when it counts for a time range
            "failed_at": failed_at.get((d.get("last_run_id"), d["source"])) if state == "failed" else None,
        })
    return [d for d in out if status is None or d["status"] == status]


def list_sources(
    records: SQLiteRecordStore, active_files: Iterable[str] = (), now: datetime | None = None
) -> list[dict[str, Any]]:
    """One row per source: kind, documents, chunks, last indexed, failed and stale counts, status."""
    groups: dict[str, dict[str, Any]] = {}
    for d in list_documents(records, active_files=active_files, now=now):
        g = groups.setdefault(d["source_id"], {
            "id": d["source_id"], "kind": SOURCE_KIND, "name": d["source"], "documents": 0, "chunks": 0,
            "failed": 0, "stale_docs": 0, "indexing": 0, "last_indexed": None})
        g["documents"] += 1
        g["chunks"] += d["chunks"]
        g["failed"] += d["status"] == "failed"
        g["stale_docs"] += d["status"] == "stale"
        g["indexing"] += d["status"] == "indexing"
        if d["updated_at"] and (g["last_indexed"] is None or d["updated_at"] > g["last_indexed"]):
            g["last_indexed"] = d["updated_at"]
    out = []
    for g in groups.values():
        indexing, failed, stale_docs = g.pop("indexing"), g["failed"], g["stale_docs"]
        g["stale"] = stale_docs == g["documents"] and g["documents"] > 0  # nothing in it was refreshed lately
        g["status"] = ("indexing" if indexing else "failed" if failed else "stale" if g["stale"] else "indexed")
        out.append(g)
    return sorted(out, key=lambda g: g["last_indexed"] or "", reverse=True)


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while block := f.read(1 << 20):
            h.update(block)
    return h.hexdigest()


def find_original(source: str, last_run_id: str | None, sha256: str | None = None, failed: bool = False) -> Path | None:
    """The kept original of a document, searched tier by tier (newest file wins inside a tier).

    A document that is not failed looks in the raw store (its last run, then any run), then the quarantine copies.
    A failed document looks first at the quarantine copy of its last run, which holds the version that failed, and
    only then at the raw store. With `sha256`, a copy of another version (or of another document whose name was
    squeezed to the same file name by older versions) is never returned, except a failed document's own failed copy.
    """
    settings = get_settings()

    def raw_tier(run: str | None, name: str) -> list[Path]:
        if not settings.raw_dir.is_dir():
            return []
        runs = [settings.raw_dir / run] if run else [d for d in settings.raw_dir.iterdir() if d.is_dir()]
        return [p for r in runs if (p := r / name).is_file()]

    def failed_tier(run: str | None, name: str) -> list[Path]:
        if not settings.failed_dir.is_dir():
            return []
        runs = [settings.failed_dir / run] if run else [d for d in settings.failed_dir.iterdir() if d.is_dir()]
        return [p for r in runs for p in (r / name).glob("original.*") if p.is_file()]

    own = bool(last_run_id)
    raw = ([(lambda n: raw_tier(last_run_id, n), True)] if own else []) + [(lambda n: raw_tier(None, n), True)]
    quarantine = ([(lambda n: failed_tier(last_run_id, n), not failed)] if own else []) + [(lambda n: failed_tier(None, n), not failed)]
    for tier, checked in (quarantine[:own] + raw + quarantine[own:] if failed else raw + quarantine):
        for name in name_variants(source):  # the current name first: the old lossy name may belong to another document
            paths = tier(name)
            if sha256 and checked:
                paths = [p for p in paths if _sha256(p) == sha256]
            if paths:
                return max(paths, key=lambda p: p.stat().st_mtime)
    return None


def remove_document(
    doc_id: str, records: SQLiteRecordStore, vector: ChromaVectorStore, keyword: SQLiteKeywordStore
) -> dict[str, Any] | None:
    """Delete vectors, keyword rows and the record of one document (originals stay). None if it is unknown.

    The record is marked failed first and removed last, so a failure half way leaves a visible, retryable document
    (delete it again) and never an 'indexed' record whose chunks are partly gone.
    """
    doc = records.get("documents", doc_id)
    if doc is None:
        return None
    records.update("documents", doc_id, {"status": "failed", "error_code": "delete_incomplete"})
    vector.delete_where({"doc_id": doc_id})
    keyword.delete_where(doc_id=doc_id)
    records.delete("documents", doc_id)
    return {"deleted": doc_id, "name": doc["source"], "chunks": doc.get("chunks") or 0}
