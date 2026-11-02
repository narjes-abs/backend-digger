"""Keep only one source: remove every trace of all other sources from every store the ingest pipeline writes.

CLI (run it through `scripts/keep-only-source.sh`):
    python -m core.ingest.keep_only --data-dir DIR SOURCE [--dry-run]

A *source* here is the first path segment of `documents.source` (`paypal/a.json` -> `paypal`). A document whose
name has no folder (`manifest.json`) belongs to no source ("top-level files") and is removed too. Matching is exact
and case-sensitive. (`documents.doc_id` is a hash of the name, so it cannot tell sources apart.)

Stores handled, each classified into kept / to remove, from current state only (so a second run removes nothing):
  records.sqlite    documents (via catalog.remove_document), ingest_stages / ingest_errors / ingest_flags rows of removed
                    files, ingest_runs that only referenced removed files, and those runs' file-less error rows
  chroma (chunks)   every chunk whose metadata doc_id is not a kept document (ChromaVectorStore.delete in batches); then the
                    vector folder is rebuilt from the kept chunks, checked against the originals and swapped in, because
                    deleting leaves vectors and texts inside Chroma's index files and free pages
  keywords.sqlite   every row whose doc_id is not a kept document (SQLiteKeywordStore.delete_ids), FTS optimised, VACUUMed
  raw/ failed/ uploads/   per-run folders: originals, quarantine folders and staged uploads of removed files
  chroma-map.json   the saved 2D map is deleted (the backend rebuilds it on demand)
Left alone on purpose (see `LEFT_ALONE`): chat history, feedback, logs, eval history, profiles, the code index.

The run refuses when the kept source has no documents or no vector chunks, and exits non-zero when the stores after
the run do not match the plan. Stop the backend first: a process holding the databases open makes it refuse.
"""

import argparse
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings

from core.ingest.catalog import remove_document
from core.ingest.quarantine import name_variants
from core.storage import ChromaVectorStore, SQLiteKeywordStore, SQLiteRecordStore

TOP_LEVEL = "(top-level files)"
_RUN_DIR_RE = re.compile(r"^[0-9a-f]{12}$")  # run ids are uuid4().hex[:12]; other folders are not run folders
_BATCH = 1000
_SLACK_LIMIT = 0.15  # share of unused pages in Chroma's database above which the vector files are rebuilt (a fresh one has about 5%)

LEFT_ALONE: tuple[tuple[str, str], ...] = (
    ("feedback.sqlite", "chat feedback history; it holds answers, not documents"),
    ("checkpoints.sqlite, assistant_checkpoints.sqlite", "chat and assistant conversation history"),
    ("profiles.sqlite", "index settings and profiles; nothing in it is per source"),
    ("project_keywords.sqlite, chroma collection project_docs", "the developer assistant's index of this project's own code, not ingested data"),
    ("eval.sqlite, eval/", "evaluation history (past runs) and the test set; the test set may name removed files"),
    ("logs/", "ingest and request logs, kept as history"),
    ("mock/", "generated sample inputs, not written by the ingest pipeline"),
    ("db/seed_manifest.json", "a list of ids made by the demo seed script"),
)


class Refused(Exception):
    """The run must not start (bad input, backend running, unsafe state)."""


class _NoEmbeddings(Embeddings):
    """Deleting and reading chunks never embeds; any attempt to embed is a bug (and would be a paid call)."""

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        raise RuntimeError("keep_only must not embed")

    def embed_query(self, text: str) -> list[float]:
        raise RuntimeError("keep_only must not embed")


def source_of(name: str) -> str | None:
    """First path segment of a document name; None for a name without a folder."""
    return name.split("/", 1)[0] if "/" in name else None


@dataclass(frozen=True)
class Paths:
    data: Path

    @property
    def db(self) -> Path: return self.data / "db"
    @property
    def records(self) -> Path: return self.db / "records.sqlite"
    @property
    def keywords(self) -> Path: return self.db / "keywords.sqlite"
    @property
    def chroma(self) -> Path: return self.db / "chroma"
    @property
    def map_cache(self) -> Path: return self.db / "chroma-map.json"
    @property
    def raw(self) -> Path: return self.data / "raw"
    @property
    def failed(self) -> Path: return self.data / "failed"
    @property
    def uploads(self) -> Path: return self.data / "uploads"


# --------------------------------------------------------------------------------------------------- inventory

@dataclass
class Inventory:
    """What exists and what would go, for one kept source. `report()` turns it into table rows."""

    source: str
    kept_docs: dict[str, str] = field(default_factory=dict)  # doc_id -> name
    drop_docs: dict[str, str] = field(default_factory=dict)
    doc_status: dict[str, Counter] = field(default_factory=lambda: {"kept": Counter(), "drop": Counter()})
    chroma_kept: int = 0
    chroma_drop: list[str] = field(default_factory=list)
    chroma_collections: dict[str, int] = field(default_factory=dict)
    kw_kept: int = 0
    kw_drop: list[str] = field(default_factory=list)
    kw_fts_rows: int = 0
    kw_rows: int = 0
    rec_rows: dict[str, tuple[int, int]] = field(default_factory=dict)  # table -> (kept, drop)
    rec_drop_files: set[str] = field(default_factory=set)
    runs_drop: list[str] = field(default_factory=list)
    runs_kept: int = 0
    runs_mixed: int = 0
    runs_unlinked: int = 0
    raw_kept: int = 0
    raw_drop: list[Path] = field(default_factory=list)
    raw_orphans: int = 0
    failed_kept: int = 0
    failed_drop: list[Path] = field(default_factory=list)
    uploads_kept: int = 0
    uploads_drop: list[Path] = field(default_factory=list)
    other_dirs: list[str] = field(default_factory=list)  # folders in raw/failed/uploads that are not run folders
    chroma_slack: float = 0.0  # share of unused pages in chroma.sqlite3: deleted chunks linger there and in the index files
    map_cache: Path | None = None
    map_stale: bool = False
    extra_db_files: list[str] = field(default_factory=list)

    def removals(self) -> int:
        """Everything still to remove (0 = the stores hold only the kept source)."""
        return (len(self.drop_docs) + len(self.chroma_drop) + len(self.kw_drop) + sum(d for _, d in self.rec_rows.values())
                + len(self.runs_drop) + len(self.raw_drop) + len(self.failed_drop) + len(self.uploads_drop) + int(self.map_stale)
                + int(self.chroma_slack > _SLACK_LIMIT))

    def kept_counts(self) -> dict[str, int]:
        """What must be identical before and after: the kept source's share of each store."""
        out = {"documents": len(self.kept_docs), "chroma chunks": self.chroma_kept, "keyword rows": self.kw_kept,
               "ingest_runs": self.runs_kept, "raw files": self.raw_kept, "failed folders": self.failed_kept,
               "upload files": self.uploads_kept}
        out.update({t: k for t, (k, _) in self.rec_rows.items()})
        return out

    def report(self) -> list[tuple[str, str, int, int]]:
        """(store, what, kept, to remove) rows."""
        rows = [("records", "documents", len(self.kept_docs), len(self.drop_docs))]
        rows += [("records", t, k, d) for t, (k, d) in self.rec_rows.items()]
        rows += [("records", "ingest_runs", self.runs_kept, len(self.runs_drop)),
                 ("chroma", "chunks (vectors)", self.chroma_kept, len(self.chroma_drop)),
                 ("keywords", "chunk rows", self.kw_kept, len(self.kw_drop)),
                 ("raw/", "original files", self.raw_kept, len(self.raw_drop)),
                 ("failed/", "quarantine folders", self.failed_kept, len(self.failed_drop)),
                 ("uploads/", "staged files", self.uploads_kept, len(self.uploads_drop)),
                 ("db/", "saved 2D map", 0 if self.map_cache is None else int(not self.map_stale), int(self.map_stale))]
        return rows


def _query_conn(path: Path) -> sqlite3.Connection | None:
    if not path.is_file():
        return None
    conn = sqlite3.connect(path, timeout=30)
    conn.execute("PRAGMA query_only=ON")  # the inventory never writes, so a dry run cannot change data
    return conn


def _rows(conn: sqlite3.Connection | None, sql: str) -> list[tuple]:
    if conn is None:
        return []
    try:
        return conn.execute(sql).fetchall()
    except sqlite3.OperationalError:  # a table this database does not have
        return []


def sources_of_documents(paths: Paths) -> Counter:
    """Documents per source (TOP_LEVEL for names without a folder), for messages and the refusal list."""
    conn = _query_conn(paths.records)
    c: Counter = Counter()
    for (name,) in _rows(conn, "SELECT source FROM documents"):
        c[source_of(name) or TOP_LEVEL] += 1
    if conn:
        conn.close()
    return c


def _name_is_kept(name: str, source: str, kept_names: set[str], drop_names: set[str]) -> bool:
    """Is this raw / quarantine file name the original of a kept document? A name that matches no document record
    is kept only when it is plainly the kept source's (`<source>__...`); anything else is an orphan and goes."""
    if name in kept_names:
        return True
    if name in drop_names:
        return False
    return name.startswith(f"{source}__")


def _run_dirs(root: Path, run_ids: set[str]) -> tuple[list[Path], list[str]]:
    """(run folders, other folder names) inside raw/, failed/ or uploads/."""
    if not root.is_dir():
        return [], []
    runs, other = [], []
    for d in sorted(p for p in root.iterdir() if p.is_dir()):
        (runs if _RUN_DIR_RE.match(d.name) or d.name in run_ids else other).append(d)
    return runs, [d.name for d in other]


def _file_of_quarantine(folder: Path) -> str | None:
    """The source file a quarantine folder holds, from its error.json or flagged.json."""
    for name in ("error.json", "flagged.json"):
        try:
            file = json.loads((folder / name).read_text(encoding="utf-8")).get("file")
        except (OSError, ValueError, AttributeError):
            continue
        if isinstance(file, str):
            return file
    return None


def inventory(paths: Paths, source: str, vector: ChromaVectorStore | None, keywords_path: Path | None = None) -> Inventory:
    """Read-only: classify everything in every store as kept or to remove."""
    inv = Inventory(source)
    rec = _query_conn(paths.records)
    for doc_id, name, status, last_run in _rows(rec, "SELECT doc_id, source, status, last_run_id FROM documents"):
        bucket = "kept" if source_of(name) == source else "drop"
        (inv.kept_docs if bucket == "kept" else inv.drop_docs)[doc_id] = name
        inv.doc_status[bucket][status or "?"] += 1
    kept_names = {n for name in inv.kept_docs.values() for n in name_variants(name)}
    drop_names = {n for name in inv.drop_docs.values() for n in name_variants(name)} - kept_names

    # records: per-file rows, then runs
    run_ids = {r for (r,) in _rows(rec, "SELECT run_id FROM ingest_runs")}
    kept_ref: set[str] = set()  # runs that still matter to the kept source
    drop_ref: set[str] = set()  # runs that touched files of other sources
    for doc_id, run in _rows(rec, "SELECT doc_id, last_run_id FROM documents"):
        if run:
            (kept_ref if doc_id in inv.kept_docs else drop_ref).add(run)
    for table in ("ingest_stages", "ingest_errors", "ingest_flags"):
        kept_n = drop_n = 0
        for run, file in _rows(rec, f"SELECT run_id, file FROM {table}"):
            if not file:  # a run-level row: it follows its run, decided below
                continue
            if source_of(file) == source:
                kept_n += 1
                kept_ref.add(run)
            else:
                drop_n += 1
                drop_ref.add(run)
                inv.rec_drop_files.add(file)
        inv.rec_rows[table] = (kept_n, drop_n)
    inv.runs_drop = sorted(r for r in run_ids if r in drop_ref and r not in kept_ref)
    inv.runs_kept = len([r for r in run_ids if r not in inv.runs_drop])
    inv.runs_mixed = len([r for r in run_ids if r in drop_ref and r in kept_ref])
    inv.runs_unlinked = len([r for r in run_ids if r not in drop_ref and r not in kept_ref])
    gone_runs = set(inv.runs_drop)
    run_level = [r for (r,) in _rows(rec, "SELECT run_id FROM ingest_errors WHERE file = '' OR file IS NULL")]  # e.g. "interrupted"
    k, d = inv.rec_rows["ingest_errors"]
    inv.rec_rows["ingest_errors"] = (k + sum(r not in gone_runs for r in run_level), d + sum(r in gone_runs for r in run_level))
    if rec:
        rec.close()

    # vector store
    if vector is not None:
        snap = vector.snapshot(with_vectors=False, with_documents=False)
        for id_, meta in zip(snap["ids"], snap["metadatas"]):
            if (meta or {}).get("doc_id") in inv.kept_docs:
                inv.chroma_kept += 1
            else:
                inv.chroma_drop.append(id_)
        inv.chroma_collections = _collection_counts(vector)
        conn = _query_conn(paths.chroma / "chroma.sqlite3")
        free, total = (next(iter(_rows(conn, f"PRAGMA {p}")), (0,))[0] for p in ("freelist_count", "page_count"))
        inv.chroma_slack = free / total if total else 0.0
        if conn:
            conn.close()

    # keyword store
    kw = _query_conn(keywords_path or paths.keywords)
    for id_, doc_id in _rows(kw, "SELECT id, doc_id FROM chunk_rows"):
        if doc_id in inv.kept_docs:
            inv.kw_kept += 1
        else:
            inv.kw_drop.append(id_)
    inv.kw_rows = inv.kw_kept + len(inv.kw_drop)
    inv.kw_fts_rows = next(iter(r[0] for r in _rows(kw, "SELECT COUNT(*) FROM chunks_fts")), 0)
    if kw:
        kw.close()

    # files on disk
    runs, other = _run_dirs(paths.raw, run_ids)
    inv.other_dirs += [f"raw/{n}" for n in other]
    for run in runs:
        for f in sorted(p for p in run.iterdir() if p.is_file()):
            if _name_is_kept(f.name, source, kept_names, drop_names):
                inv.raw_kept += 1
            else:
                inv.raw_drop.append(f)
                inv.raw_orphans += f.name not in drop_names
    runs, other = _run_dirs(paths.failed, run_ids)
    inv.other_dirs += [f"failed/{n}" for n in other]
    for run in runs:
        for folder in sorted(p for p in run.iterdir() if p.is_dir()):
            file = _file_of_quarantine(folder)
            kept = (source_of(file) == source) if file is not None else _name_is_kept(folder.name, source, kept_names, drop_names)
            if kept:
                inv.failed_kept += 1
            else:
                inv.failed_drop.append(folder)
    runs, other = _run_dirs(paths.uploads, run_ids)
    inv.other_dirs += [f"uploads/{n}" for n in other]
    for run in runs:
        for f in sorted(p for p in run.rglob("*") if p.is_file()):
            rel = f.relative_to(run).as_posix()
            if source_of(rel) == source:
                inv.uploads_kept += 1
            else:
                inv.uploads_drop.append(f)

    # saved map
    if paths.map_cache.is_file():
        inv.map_cache = paths.map_cache
        try:
            ids = json.loads(paths.map_cache.read_text(encoding="utf-8")).get("ids", [])
            kept_ids = set(ids) - set(inv.chroma_drop)
            inv.map_stale = bool(inv.chroma_drop) or len(kept_ids) != inv.chroma_kept
        except (OSError, ValueError, AttributeError):
            inv.map_stale = True  # unreadable: rebuilding is the only safe state
    known = {"records.sqlite", "keywords.sqlite", "profiles.sqlite", "chroma", "chroma-map.json", "feedback.sqlite", "eval.sqlite",
             "checkpoints.sqlite", "assistant_checkpoints.sqlite", "project_keywords.sqlite", "seed_manifest.json", "README.md"}
    inv.extra_db_files = sorted(p.name for p in paths.db.iterdir()
                                if p.name not in known and not re.search(r"-(wal|shm)$", p.name)) if paths.db.is_dir() else []
    return inv


# ------------------------------------------------------------------------------------------------------ safety

def running_holders(paths: Paths) -> list[str] | None:
    """Process ids that have the databases open (a running backend), or None when `lsof` is not available."""
    files = [paths.records, paths.keywords, paths.chroma / "chroma.sqlite3"]
    try:
        out = subprocess.run(["lsof", "-t", "--", *map(str, (f for f in files if f.exists()))], check=False, capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.SubprocessError):
        return None
    return sorted({p for p in out.stdout.split() if p != str(os.getpid())})


def check_running(paths: Paths, *, dry_run: bool, assume_stopped: bool = False) -> list[str]:
    """Refuse (raise Refused) while a process has the databases open; a dry run only warns. Returns the warnings."""
    holders = running_holders(paths)
    if holders:
        msg = f"A running process has the databases open (pid {', '.join(holders)}). Stop the backend first."
        if not dry_run:
            raise Refused(msg)
        return [msg + " A dry run only reads, so it went on."]
    if holders is None and not dry_run and not assume_stopped:
        raise Refused("`lsof` is not available, so a running backend cannot be detected. Stop it, then pass --assume-stopped.")
    return []


def check_source(paths: Paths, source: str, inv: Inventory) -> None:
    """Refuse (raise Refused) when the kept source would leave the system empty or does not exist."""
    if not paths.records.is_file():
        raise Refused(f"No records database at {paths.records}. Is --data-dir right?")
    if not inv.kept_docs:
        have = sources_of_documents(paths)
        near = [s for s in have if s.lower() == source.lower() and s != source]
        hint = f" Did you mean {near[0]!r}? Names are case-sensitive." if near else ""
        raise Refused(f"The kept source {source!r} has no documents, so this would empty the system. Sources present: "
                      + ", ".join(f"{s} ({n})" for s, n in sorted(have.items())) + "." + hint)
    if not inv.chroma_kept:
        raise Refused(f"The kept source {source!r} has {len(inv.kept_docs)} document(s) but no vector chunks, so this would leave nothing to search.")


# ------------------------------------------------------------------------------------------------------ apply

def _batches(items: Sequence[Any], n: int = _BATCH) -> Iterable[Sequence[Any]]:
    for i in range(0, len(items), n):
        yield items[i:i + n]


def _prune_empty(folders: Iterable[Path], stop: Path) -> None:
    for folder in sorted(set(folders), key=lambda p: -len(p.parts)):
        p = folder
        while p != stop and p.is_dir() and not any(p.iterdir()):
            p.rmdir()
            p = p.parent


def compact_sqlite(path: Path, *, fts: bool = False) -> None:
    """Fold the WAL into the file and rebuild it, so removed text does not linger in free pages."""
    if not path.is_file():
        return
    conn = sqlite3.connect(path, timeout=30, isolation_level=None)
    try:
        if fts:
            conn.execute("INSERT INTO chunks_fts(chunks_fts) VALUES('optimize')")
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        conn.execute("VACUUM")
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    finally:
        conn.close()


def _stop_chroma(*stores: ChromaVectorStore) -> None:
    """Stop the stores' Chroma systems (this flushes their index to disk) and forget them, so the folders can be moved."""
    from chromadb.api.shared_system_client import SharedSystemClient

    for system in [s._chroma._client._system for s in stores]:
        system.stop()
    SharedSystemClient.clear_system_cache()


def recover_swap(paths: Paths) -> str | None:
    """Undo an interrupted vector-store rebuild: the old folder is only deleted after the new one is verified, so a leftover
    `chroma.old` means the new folder may be unverified. Put the old one back and drop the rest. Returns what it did."""
    new, old = paths.db / "chroma.new", paths.db / "chroma.old"
    did = None
    if old.exists():
        shutil.rmtree(paths.chroma, ignore_errors=True)
        old.rename(paths.chroma)
        did = "restored chroma.old after an interrupted rebuild"
    if new.exists():
        shutil.rmtree(new, ignore_errors=True)
        did = did or "removed a half-built chroma.new"
    return did


def _chunk_batches(full: dict[str, Any], n: int = _BATCH) -> Iterable[tuple[list[Document], list[str], list[list[float]]]]:
    for i in range(0, len(full["ids"]), n):
        sl = slice(i, i + n)
        yield ([Document(page_content=t or "", metadata=m or {}) for t, m in zip(full["documents"][sl], full["metadatas"][sl])],
               list(full["ids"][sl]), [list(map(float, v)) for v in full["embeddings"][sl]])


def rebuild_vector_store(paths: Paths, vector: ChromaVectorStore, say=print) -> tuple[ChromaVectorStore, bool]:
    """Deleting chunks leaves their vectors and texts inside Chroma's index files and free database pages. Write the
    remaining chunks (same ids, texts, metadata and vectors) into a fresh folder, check it against the originals, and swap
    it in. Returns (store to use from now on, rebuilt?). Skipped, with the old store kept, when Chroma holds anything else
    than the `chunks` collection with data, or the new collection's configuration differs."""
    others = {n: c for n, c in _collection_counts(vector).items() if n != "chunks" and c}
    if others:
        say(f"  vector files not rebuilt: other collections hold data ({', '.join(others)})")
        return vector, False
    old_cfg = vector._chroma._collection.configuration
    full = vector.snapshot(with_vectors=True)
    new_dir, old_dir = paths.db / "chroma.new", paths.db / "chroma.old"
    shutil.rmtree(new_dir, ignore_errors=True)
    fresh = ChromaVectorStore(_NoEmbeddings(), persist_dir=new_dir)
    for docs, ids, vecs in _chunk_batches(full):
        fresh.upsert_with_vectors(docs, ids, vecs)
    if fresh._chroma._collection.configuration != old_cfg:
        _stop_chroma(fresh)
        shutil.rmtree(new_dir, ignore_errors=True)
        say("  vector files not rebuilt: the new collection's configuration differs from the old one")
        return vector, False
    _stop_chroma(fresh, vector)
    paths.chroma.rename(old_dir)
    new_dir.rename(paths.chroma)
    check = ChromaVectorStore(_NoEmbeddings(), persist_dir=paths.chroma)
    got = check.snapshot(with_vectors=True)
    same = (sorted(got["ids"]) == sorted(full["ids"]) and _by_id(got) == _by_id(full))
    if not same:
        _stop_chroma(check)
        shutil.rmtree(paths.chroma)
        old_dir.rename(paths.chroma)
        raise RuntimeError("the rebuilt vector store differs from the original; the original was put back")
    shutil.rmtree(old_dir)
    say(f"  vector files rebuilt: {len(full['ids'])} chunks copied and verified; the old index files are gone")
    return check, True


def _by_id(snap: dict[str, Any]) -> dict[str, tuple[str, str, bytes]]:
    return {i: (t or "", json.dumps(m or {}, sort_keys=True), np.asarray(v, dtype=np.float32).tobytes())
            for i, t, m, v in zip(snap["ids"], snap["documents"], snap["metadatas"], snap["embeddings"])}


def _collection_counts(vector: ChromaVectorStore) -> dict[str, int]:
    client = vector._chroma._client
    return {getattr(c, "name", str(c)): client.get_collection(getattr(c, "name", str(c))).count() for c in client.list_collections()}


def apply(paths: Paths, inv: Inventory, vector: ChromaVectorStore, say=print) -> ChromaVectorStore:
    """Delete everything `inv` lists. Order: saved map first (never stale), documents (crash-safe, one by one), sweeps of the
    vector and keyword stores, run records, then files. Safe to repeat after a crash: a rerun recomputes from what is left."""
    if inv.map_cache is not None:
        inv.map_cache.unlink(missing_ok=True)
    paths.map_cache.with_suffix(".tmp").unlink(missing_ok=True)
    records = SQLiteRecordStore(paths.records)
    keywords = SQLiteKeywordStore(paths.keywords)
    try:
        for n, doc_id in enumerate(sorted(inv.drop_docs), 1):
            remove_document(doc_id, records, vector, keywords)
            if n % 50 == 0 or n == len(inv.drop_docs):
                say(f"  documents removed: {n}/{len(inv.drop_docs)}")
        # sweeps: chunks of removed documents that remove_document did not reach, and chunks with no document at all
        snap = vector.snapshot(with_vectors=False, with_documents=False)
        stray = [i for i, m in zip(snap["ids"], snap["metadatas"]) if (m or {}).get("doc_id") not in inv.kept_docs]
        for part in _batches(stray):
            vector.delete(list(part))
        if stray:
            say(f"  vector sweep: {len(stray)} more chunks removed")
        rows = keywords._conn().execute("SELECT id, doc_id FROM chunk_rows").fetchall()
        stray_kw = [i for i, d in rows if d not in inv.kept_docs]
        for part in _batches(stray_kw):
            keywords.delete_ids(list(part))
        if stray_kw:
            say(f"  keyword sweep: {len(stray_kw)} more rows removed")
        # run bookkeeping: rows of removed files, then the runs that only referenced them
        for file in sorted(inv.rec_drop_files):
            for table in ("ingest_stages", "ingest_errors", "ingest_flags"):
                records.delete_where(table, {"file": file})
        for run in inv.runs_drop:
            for table in ("ingest_stages", "ingest_errors", "ingest_flags"):
                records.delete_where(table, {"run_id": run})
            records.delete("ingest_runs", run)
    finally:
        records.close()
        keywords.close()
    for f in inv.raw_drop + inv.uploads_drop:
        f.unlink(missing_ok=True)
    for folder in inv.failed_drop:
        for p in sorted(folder.rglob("*"), reverse=True):
            p.unlink() if p.is_file() or p.is_symlink() else p.rmdir()
        folder.rmdir()
    _prune_empty([f.parent for f in inv.raw_drop], paths.raw)
    _prune_empty([f.parent for f in inv.failed_drop], paths.failed)
    _prune_empty([f.parent for f in inv.uploads_drop], paths.uploads)
    compact_sqlite(paths.records)
    compact_sqlite(paths.keywords, fts=True)
    if inv.chroma_drop or inv.drop_docs or inv.chroma_slack > _SLACK_LIMIT:
        vector, _ = rebuild_vector_store(paths, vector, say)
    return vector


# --------------------------------------------------------------------------------------------------------- CLI

def _print_report(inv: Inventory, title: str, out=print) -> None:
    out(title)
    out(f"  {'store':<10} {'what':<22} {'kept':>8} {'to remove':>10}")
    for store, what, kept, drop in inv.report():
        out(f"  {store:<10} {what:<22} {kept:>8} {drop:>10}")
    if inv.runs_mixed:
        out(f"  note: {inv.runs_mixed} run(s) hold files of the kept source and of others; kept, their file/chunk counters are not recomputed")
    if inv.raw_orphans:
        out(f"  note: {inv.raw_orphans} original file(s) in raw/ match no document record (left over from earlier removals); they are removed")
    if inv.runs_unlinked:
        out(f"  note: {inv.runs_unlinked} run(s) have no file rows at all; left alone")
    for d in inv.other_dirs:
        out(f"  note: {d} is not a run folder; left alone")
    for name in inv.extra_db_files:
        out(f"  note: db/{name} is not a store this tool knows; left alone")
    other = {c: n for c, n in inv.chroma_collections.items() if c != "chunks"}
    if other:
        out("  note: other chroma collections left alone: " + ", ".join(f"{c} ({n} items)" for c, n in other.items()))
    if inv.chroma_slack > _SLACK_LIMIT:
        out(f"  note: {inv.chroma_slack:.0%} of the vector database is unused pages; removed chunks still linger in its files, so they are rebuilt")
    if inv.kw_fts_rows != inv.kw_rows:
        out(f"  note: keyword index holds {inv.kw_fts_rows} text rows for {inv.kw_rows} chunk rows")


def _compare(before: Inventory, after: Inventory) -> list[str]:
    """Problems after the run: anything still to remove, or a kept count that moved."""
    problems = [f"{what}: {drop} still to remove" for _, what, _, drop in after.report() if drop]
    if after.chroma_slack > _SLACK_LIMIT:
        problems.append("the vector files still hold removed chunks (not rebuilt)")
    b, a = before.kept_counts(), after.kept_counts()
    problems += [f"kept {k} changed: {b[k]} -> {a[k]}" for k in b if b[k] != a[k]]
    if after.kw_fts_rows != after.kw_rows:
        problems.append(f"keyword text rows {after.kw_fts_rows} != chunk rows {after.kw_rows}")
    return problems


def run(data_dir: Path, source: str, *, dry_run: bool = False, assume_stopped: bool = False, out=print) -> int:
    """The whole job; returns the exit code (0 ok, 1 stores do not match the plan after the run, 2 refused)."""
    paths = Paths(Path(data_dir).resolve())
    vector = None
    try:
        warnings = check_running(paths, dry_run=dry_run, assume_stopped=assume_stopped)
        leftovers = [p.name for p in (paths.db / "chroma.old", paths.db / "chroma.new") if p.exists()]
        if leftovers and dry_run:
            warnings.append(f"db/{', db/'.join(leftovers)} left by an interrupted run; a real run puts things back first")
        if leftovers and not dry_run:
            out(f"recovery: {recover_swap(paths)}")
        if (paths.chroma / "chroma.sqlite3").is_file():
            vector = ChromaVectorStore(_NoEmbeddings(), persist_dir=paths.chroma)
        before = inventory(paths, source, vector)
        check_source(paths, source, before)
    except Refused as exc:
        out(f"refused: {exc}")
        return 2
    out(f"data folder: {paths.data}")
    out(f"keeping source: {source!r}  ({len(before.kept_docs)} documents; removing {len(before.drop_docs)})")
    for w in warnings:
        out(f"warning: {w}")
    _print_report(before, "BEFORE" if not dry_run else "DRY RUN: nothing is removed. What would happen:", out)
    if dry_run:
        out("left alone on purpose:")
        for store, why in LEFT_ALONE:
            out(f"  {store}: {why}")
        return 0
    if not before.removals():
        out("nothing to remove: the stores already hold only this source.")
        return 0
    vector = apply(paths, before, vector, say=out)
    after = inventory(paths, source, vector)
    _print_report(after, "AFTER", out)
    problems = _compare(before, after)
    if problems:
        out("MISMATCH:")
        for p in problems:
            out(f"  {p}")
        return 1
    out(f"done: kept {len(after.kept_docs)} documents, {after.chroma_kept} vectors, {after.kw_kept} keyword rows; nothing else is left.")
    out("left alone on purpose: " + "; ".join(s for s, _ in LEFT_ALONE))
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m core.ingest.keep_only", description=__doc__.split("\n\n")[0])
    ap.add_argument("source", help="the source to keep: the first folder of the document names, e.g. paypal")
    ap.add_argument("--data-dir", required=True, help="the data folder (holds db/, raw/, failed/, uploads/)")
    ap.add_argument("--dry-run", action="store_true", help="print what would be removed and kept; remove nothing")
    ap.add_argument("--assume-stopped", action="store_true", help="skip the running-backend check when lsof is missing")
    args = ap.parse_args(argv)
    return run(Path(args.data_dir), args.source, dry_run=args.dry_run, assume_stopped=args.assume_stopped)


if __name__ == "__main__":
    sys.exit(main())
