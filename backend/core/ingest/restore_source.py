"""Restore whole sources from another data folder, without calling any embedding model.

CLI (run it through `scripts/restore-source.sh`):
    python -m core.ingest.restore_source --from-dir DIR --data-dir DIR SOURCE [SOURCE ...] [--dry-run]

The reverse of `keep_only`: a *source* is the first path segment of `documents.source` (`PSD2/a.json` -> `PSD2`). For each
source the run copies, from `--from-dir` into `--data-dir`, with the same doc ids and chunk ids:
  chroma (chunks)   every chunk of the source's documents: stored vector (copied, never recomputed), text and metadata
                    (ChromaVectorStore.upsert_with_vectors); the new chunks are read back and compared byte for byte
  keywords.sqlite   the same chunks' keyword rows (text and metadata copied; the identifier column is rebuilt from them)
  records.sqlite    the `documents` rows, and what the Data sources screen reads to show them: the ingest run each document
                    points at (`last_run_id`; its name is the label of the source, its row feeds the runs list), plus that
                    run's `ingest_stages` / `ingest_errors` / `ingest_flags` rows for the source's files. Older runs that
                    no document points at are not copied. A run that also holds files of other sources is copied whole
                    (its file and chunk counters are not split). All of it is written in one transaction, after the files
                    and vectors, so a run that stops half way leaves no document row and a rerun starts that source again.
  raw/<run>/<name>  the originals of the documents (the file the run kept for each); failed/<run>/<name> quarantine folders
                    of the source's files, when there are any
  chroma-map.json   deleted in --data-dir, so the backend rebuilds the 2D map
Not copied: uploads/, chat history, feedback, logs, eval history, profiles (nothing there is per source).

Safe to repeat: a source whose documents are already in --data-dir (same doc ids) is skipped, so a second run changes
nothing. Refused (nothing written): a source missing in --from-dir, a source already in --data-dir with a different document
set, a different embedding size, or a process holding the databases open. Exit code 0 ok, 1 stores do not match the plan
after the run, 2 refused. Stop the backend first.
"""

import argparse
import filecmp
import json
import shutil
import sqlite3
import sys
from dataclasses import dataclass, field
from pathlib import Path

from langchain_core.documents import Document

from core.ingest.keep_only import (Paths, Refused, _NoEmbeddings, _batches, _by_id, _query_conn, _stop_chroma, check_running,
                                   sources_of_documents, source_of)
from core.ingest.quarantine import name_variants
from core.storage import ChromaVectorStore, SQLiteKeywordStore, SQLiteRecordStore
from core.storage.record_store import TABLES

_FILE_TABLES = ("ingest_stages", "ingest_errors", "ingest_flags")


@dataclass
class SourcePlan:
    source: str
    docs: dict[str, dict] = field(default_factory=dict)  # doc_id -> documents row, as in --from-dir
    present: bool = False  # the documents are already in --data-dir: nothing to do
    chunk_ids: list[str] = field(default_factory=list)
    kw_ids: list[str] = field(default_factory=list)
    runs: list[str] = field(default_factory=list)  # runs the documents point at
    new_runs: list[dict] = field(default_factory=list)  # their rows, for those not yet in --data-dir
    rows: dict[str, list[dict]] = field(default_factory=lambda: {t: [] for t in _FILE_TABLES})  # rows of the source's files
    run_level: list[dict] = field(default_factory=list)  # file-less error rows of the new runs
    files: list[tuple[Path, Path]] = field(default_factory=list)  # (from, to) originals still to copy
    folders: list[tuple[Path, Path]] = field(default_factory=list)  # (from, to) quarantine folders still to copy
    no_original: int = 0
    mixed_runs: list[str] = field(default_factory=list)
    size: int = 0

    def counts(self) -> dict[str, int]:
        return {"documents": len(self.docs), "chunks (vectors)": len(self.chunk_ids), "keyword rows": len(self.kw_ids),
                "runs added": len(self.new_runs), **{t: len(r) for t, r in self.rows.items()},
                "original files": len(self.files), "quarantine folders": len(self.folders)}


def _dicts(conn: sqlite3.Connection | None, sql: str, params: tuple = ()) -> list[dict]:
    if conn is None:
        return []
    try:
        cur = conn.execute(sql, params)
    except sqlite3.OperationalError:  # a table this database does not have
        return []
    cols = [c[0] for c in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


def _size(path: Path) -> int:
    return sum(f.stat().st_size for f in ([path] if path.is_file() else path.rglob("*")) if f.is_file())


def _plan(src: Paths, dst: Paths, source: str, light: dict, src_kw: dict[str, list[str]]) -> SourcePlan:
    """Read-only: what restoring `source` would copy. Raises Refused for a source that cannot be restored."""
    p = SourcePlan(source)
    rec = _query_conn(src.records)
    all_docs = _dicts(rec, "SELECT * FROM documents")
    p.docs = {d["doc_id"]: d for d in all_docs if source_of(d["source"]) == source}
    if not p.docs:
        have = sources_of_documents(src)
        near = [s for s in have if s.lower() == source.lower() and s != source]
        raise Refused(f"source {source!r} has no documents in {src.data}. Sources there: "
                      + ", ".join(f"{s} ({n})" for s, n in sorted(have.items())) + "."
                      + (f" Did you mean {near[0]!r}? Names are case-sensitive." if near else ""))
    mine = _query_conn(dst.records)
    there = {d["doc_id"] for d in _dicts(mine, "SELECT doc_id, source FROM documents") if source_of(d["source"]) == source}
    if there:
        if there != set(p.docs):
            raise Refused(f"source {source!r} is already in {dst.data} with a different document set ({len(there)} there, "
                          f"{len(p.docs)} in {src.data}); nothing is overwritten. Remove it there first if you want the other copy.")
        p.present = True
    have_runs = {r["run_id"] for r in _dicts(mine, "SELECT run_id FROM ingest_runs")}
    if mine:
        mine.close()
    if p.present:
        if rec:
            rec.close()
        return p

    p.runs = sorted({d["last_run_id"] for d in p.docs.values() if d["last_run_id"]})
    p.new_runs = [r for r in _dicts(rec, "SELECT * FROM ingest_runs") if r["run_id"] in p.runs and r["run_id"] not in have_runs]
    new = {r["run_id"] for r in p.new_runs}
    for table in _FILE_TABLES:
        for r in _dicts(rec, f"SELECT * FROM {table}"):
            if r["run_id"] not in p.runs:
                continue
            if source_of(r["file"] or "") == source:
                p.rows[table].append(r)
            elif not r["file"] and table == "ingest_errors" and r["run_id"] in new:
                p.run_level.append(r)
    p.mixed_runs = sorted({r["run_id"] for r in _dicts(rec, "SELECT run_id, file FROM ingest_stages")
                           if r["run_id"] in new and source_of(r["file"] or "") != source})
    if rec:
        rec.close()
    by_doc: dict[str, list[str]] = {}
    for id_, meta in zip(light["ids"], light["metadatas"]):
        by_doc.setdefault((meta or {}).get("doc_id"), []).append(id_)
    p.chunk_ids = [i for d in p.docs for i in by_doc.get(d, [])]
    p.kw_ids = [i for d in p.docs for i in src_kw.get(d, [])]

    pairs = {(d["last_run_id"], d["source"]) for d in p.docs.values() if d["last_run_id"]}
    pairs |= {(r["run_id"], r["file"]) for rows in p.rows.values() for r in rows}
    seen: set[Path] = set()
    for run, name in sorted(pairs):
        original = next((src.raw / run / n for n in name_variants(name) if (src.raw / run / n).is_file()), None)
        if original is not None and original not in seen:
            seen.add(original)
            target = dst.raw / run / original.name
            if not target.exists():
                p.files.append((original, target))
                p.size += original.stat().st_size
            elif not filecmp.cmp(original, target, shallow=False):
                raise Refused(f"{target} exists and differs from {original}; nothing is overwritten.")
        elif original is None and (run, name) in {(d["last_run_id"], d["source"]) for d in p.docs.values()}:
            p.no_original += 1
        for n in name_variants(name):
            folder = src.failed / run / n
            if folder.is_dir() and not (dst.failed / run / n).exists():
                p.folders.append((folder, dst.failed / run / n))
                p.size += _size(folder)
    return p


def _keyword_ids(path: Path) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    conn = _query_conn(path)
    for r in _dicts(conn, "SELECT id, doc_id FROM chunk_rows"):
        out.setdefault(r["doc_id"], []).append(r["id"])
    if conn:
        conn.close()
    return out


# ------------------------------------------------------------------------------------------------------ apply

def _copy_records(dst: Paths, p: SourcePlan) -> None:
    """Runs, per-file rows and documents in one transaction (the documents are what marks the source as restored)."""
    SQLiteRecordStore(dst.records).close()  # makes sure the tables and columns are current
    conn = sqlite3.connect(dst.records, timeout=30)
    try:
        with conn:
            def put(table: str, row: dict, how: str = "INSERT OR REPLACE") -> None:
                cols = [c for c in row if c in TABLES[table][0]]
                conn.execute(f"{how} INTO {table} ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})", [row[c] for c in cols])

            for r in p.new_runs:
                put("ingest_runs", r)
            for table in _FILE_TABLES:
                for run, file in {(r["run_id"], r["file"]) for r in p.rows[table]}:  # replace, so a rerun adds no duplicates
                    conn.execute(f"DELETE FROM {table} WHERE run_id=? AND file=?", (run, file))
                for r in p.rows[table]:
                    put(table, r, "INSERT")
            for r in p.run_level:
                put("ingest_errors", r, "INSERT")
            for d in p.docs.values():
                put("documents", d)
    finally:
        conn.close()


def _copy_keywords(src: Paths, kw: SQLiteKeywordStore, p: SourcePlan) -> None:
    conn = _query_conn(src.keywords)
    try:
        for part in _batches(sorted(p.docs), 200):
            marks = ",".join("?" * len(part))
            rows = _dicts(conn, "SELECT f.id AS id, f.text AS text, f.metadata AS metadata FROM chunk_rows c "
                                f"JOIN chunks_fts f ON f.rowid = c.fts_rowid WHERE c.doc_id IN ({marks})", tuple(part))
            kw.upsert([r["id"] for r in rows], [r["text"] for r in rows], [json.loads(r["metadata"]) for r in rows])
    finally:
        conn.close()


def _copy_vectors(src_vec: ChromaVectorStore, dst_vec: ChromaVectorStore, ids: list[str]) -> None:
    for part in _batches(ids):
        got = src_vec.chunks_by_ids(part)
        dst_vec.upsert_with_vectors([Document(page_content=t or "", metadata=m or {}) for t, m in zip(got["documents"], got["metadatas"])],
                                    got["ids"], [list(map(float, v)) for v in got["embeddings"]])


def _check_vector_stores(src_vec: ChromaVectorStore, dst_vec: ChromaVectorStore) -> None:
    if src_vec._chroma._collection.configuration != dst_vec._chroma._collection.configuration:
        raise Refused("the vector collections are configured differently (distance function or index settings).")
    if dst_vec.count():
        dims = [len(c._chroma._collection.get(limit=1, include=["embeddings"])["embeddings"][0]) for c in (src_vec, dst_vec)]
        if dims[0] != dims[1]:
            raise Refused(f"the stored vectors have different sizes ({dims[0]} here, {dims[1]} in the target): another embedding model.")


def _apply(src: Paths, dst: Paths, plans: list[SourcePlan], src_vec: ChromaVectorStore, dst_vec: ChromaVectorStore, say=print) -> None:
    dst.map_cache.unlink(missing_ok=True)  # first, so the map is never older than the chunks
    dst.map_cache.with_suffix(".tmp").unlink(missing_ok=True)
    kw = SQLiteKeywordStore(dst.keywords)
    try:
        for p in plans:
            for a, b in p.files:
                b.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(a, b)
            for a, b in p.folders:
                shutil.copytree(a, b)
            _copy_vectors(src_vec, dst_vec, p.chunk_ids)
            _copy_keywords(src, kw, p)
            _copy_records(dst, p)
            say(f"  {p.source}: copied {len(p.docs)} documents, {len(p.chunk_ids)} chunks, {len(p.files)} original files")
    finally:
        kw.close()


# ------------------------------------------------------------------------------------------------------ check

def _verify(src: Paths, dst: Paths, plans: list[SourcePlan], src_vec: ChromaVectorStore, dst_vec: ChromaVectorStore) -> list[str]:
    """Problems found in --data-dir after the run (read from disk, through freshly opened stores)."""
    problems: list[str] = []
    rec = _query_conn(dst.records)
    docs = {d["doc_id"]: d for d in _dicts(rec, "SELECT doc_id, source, last_run_id FROM documents")}
    runs = {r["run_id"] for r in _dicts(rec, "SELECT run_id FROM ingest_runs")}
    kw = _query_conn(dst.keywords)
    for p in plans:
        bad = [d for d in p.docs if d not in docs]
        if bad:
            problems.append(f"{p.source}: {len(bad)} documents missing")
        missing_runs = {r for r in p.runs if r not in runs}
        if missing_runs:
            problems.append(f"{p.source}: runs missing: {', '.join(sorted(missing_runs))}")
        for table in _FILE_TABLES:
            n = len([r for r in _dicts(rec, f"SELECT run_id, file FROM {table}") if r["run_id"] in p.runs and source_of(r["file"] or "") == p.source])
            if n < len(p.rows[table]):
                problems.append(f"{p.source}: {table} has {n} rows, expected {len(p.rows[table])}")
        got = len(dst_vec.ids_of_docs(list(p.docs)))
        if got != len(p.chunk_ids):
            problems.append(f"{p.source}: {got} chunks in the vector store, expected {len(p.chunk_ids)}")
        different = 0
        for part in _batches(p.chunk_ids):
            a, b = src_vec.chunks_by_ids(part), dst_vec.chunks_by_ids(part)
            ma, mb = _by_id(a), _by_id(b)
            different += sum(1 for i in part if ma.get(i) != mb.get(i))
        if different:
            problems.append(f"{p.source}: {different} chunks differ from the original in text, metadata or vector bytes")
        n_kw = sum(_dicts(kw, f"SELECT COUNT(*) AS n FROM chunk_rows WHERE doc_id IN ({','.join('?' * len(part))})", tuple(part))[0]["n"]
                   for part in _batches(sorted(p.docs), 200))
        if n_kw != len(p.kw_ids):
            problems.append(f"{p.source}: {n_kw} keyword rows, expected {len(p.kw_ids)}")
        for _, b in p.files:
            if not b.is_file():
                problems.append(f"{p.source}: original missing: {b}")
        for _, b in p.folders:
            if not b.is_dir():
                problems.append(f"{p.source}: quarantine folder missing: {b}")
    for c in (rec, kw):
        if c:
            c.close()
    return problems


# --------------------------------------------------------------------------------------------------------- CLI

def _mb(n: int) -> str:
    return f"{n / 1_000_000:.1f} MB"


def _print_plans(plans: list[SourcePlan], out=print) -> None:
    for p in plans:
        if p.present:
            out(f"  {p.source}: already in the target ({len(p.docs)} documents); nothing to copy")
            continue
        out(f"  {p.source}: " + ", ".join(f"{n} {what}" for what, n in p.counts().items()) + f"; {_mb(p.size)} of files")
        if p.no_original:
            out(f"    note: {p.no_original} document(s) have no kept original")
        if p.mixed_runs:
            out(f"    note: run(s) {', '.join(p.mixed_runs)} also hold files of other sources; copied whole, counters as they are")


def run(from_dir: Path, data_dir: Path, sources: list[str], *, dry_run: bool = False, assume_stopped: bool = False, out=print) -> int:
    """The whole job; returns the exit code (0 ok, 1 stores do not match the plan after the run, 2 refused)."""
    src, dst = Paths(Path(from_dir).resolve()), Paths(Path(data_dir).resolve())
    src_vec = None
    try:
        if src.data == dst.data:
            raise Refused("--from-dir and --data-dir are the same folder.")
        for what, paths in (("--from-dir", src), ("--data-dir", dst)):
            if not paths.records.is_file():
                raise Refused(f"No records database at {paths.records}. Is {what} right?")
        if not (src.chroma / "chroma.sqlite3").is_file():
            raise Refused(f"No vector database at {src.chroma}. Is --from-dir right?")
        warnings = check_running(dst, dry_run=dry_run, assume_stopped=assume_stopped)
        src_vec = ChromaVectorStore(_NoEmbeddings(), persist_dir=src.chroma)
        light, src_kw = src_vec.snapshot(with_vectors=False, with_documents=False), _keyword_ids(src.keywords)
        plans = [_plan(src, dst, s, light, src_kw) for s in dict.fromkeys(sources)]
    except Refused as exc:
        out(f"refused: {exc}")
        return 2
    out(f"from: {src.data}\ninto: {dst.data}")
    for w in warnings:
        out(f"warning: {w}")
    out("DRY RUN: nothing is written. What would be copied:" if dry_run else "PLAN")
    _print_plans(plans, out)
    todo = [p for p in plans if not p.present]
    total = {k: sum(p.counts()[k] for p in todo) for k in ("documents", "chunks (vectors)", "original files")}
    out("  total: " + ", ".join(f"{n} {k}" for k, n in total.items()) + f", {_mb(sum(p.size for p in todo))} of files")
    if dry_run:
        return 0
    if not todo:
        out("nothing to restore: every source is already there.")
        return 0

    dst_vec = None
    try:
        dst_vec = ChromaVectorStore(_NoEmbeddings(), persist_dir=dst.chroma)
        _check_vector_stores(src_vec, dst_vec)
    except Refused as exc:
        out(f"refused: {exc}")
        return 2
    before = (len(document_ids(dst)), dst_vec.count())
    _apply(src, dst, todo, src_vec, dst_vec, say=out)
    _stop_chroma(src_vec, dst_vec)  # flushes the new index to disk; the check below reads it back from there
    src_vec, dst_vec = (ChromaVectorStore(_NoEmbeddings(), persist_dir=p.chroma) for p in (src, dst))
    problems = _verify(src, dst, todo, src_vec, dst_vec)
    after = (len(document_ids(dst)), dst_vec.count())
    want = (before[0] + total["documents"], before[1] + total["chunks (vectors)"])
    if after != want:
        problems.append(f"totals: {after[0]} documents and {after[1]} chunks, expected {want[0]} and {want[1]}")
    _stop_chroma(src_vec, dst_vec)
    if problems:
        out("MISMATCH:")
        for pr in problems:
            out(f"  {pr}")
        return 1
    out(f"done: {', '.join(p.source for p in todo)} restored; the target now holds {after[0]} documents and {after[1]} vector chunks "
        "(vectors compared byte for byte with the originals). The saved 2D map was deleted; the backend rebuilds it.")
    return 0


def document_ids(paths: Paths) -> list[str]:
    conn = _query_conn(paths.records)
    ids = [r["doc_id"] for r in _dicts(conn, "SELECT doc_id FROM documents")]
    if conn:
        conn.close()
    return ids


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m core.ingest.restore_source", description=__doc__.split("\n\n")[0])
    ap.add_argument("sources", nargs="+", metavar="SOURCE", help="a source to restore: the first folder of the document names, e.g. PSD2")
    ap.add_argument("--from-dir", required=True, help="the data folder to copy from (holds db/ and raw/)")
    ap.add_argument("--data-dir", required=True, help="the data folder to copy into")
    ap.add_argument("--dry-run", action="store_true", help="print what would be copied; write nothing")
    ap.add_argument("--assume-stopped", action="store_true", help="skip the running-backend check when lsof is missing")
    args = ap.parse_args(argv)
    return run(Path(args.from_dir), Path(args.data_dir), args.sources, dry_run=args.dry_run, assume_stopped=args.assume_stopped)


if __name__ == "__main__":
    sys.exit(main())
