"""run_ingest: files -> loaded -> chunked -> embedded -> stored, yielding IngestEvents as it goes.

Files run one after another by default (INGEST_FILE_WORKERS=1) or several at once; embedding also batches in parallel,
with one shared cap (EMBED_MAX_WORKERS) on embedding calls in flight across all files. One bad file never stops the rest.
Old chunks of a changed file are deleted (vectors and keywords) right before the new ones are written.

Per file: load -> chunk (junk chunks dropped) -> metadata -> injection scan (flagged chunks are not indexed) ->
embed -> write vectors + keywords. Every failure and every flagged chunk is kept under data/failed/<run>/<file>/
(see quarantine.py) and in the records. Every successfully ingested file is copied to data/raw/<run>/<name>
(see raw_store.py).
"""

import hashlib
import math
import queue
import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from uuid import uuid4

from langchain_core.embeddings import Embeddings

from core.config import Settings, get_settings
from core.contracts.ingest_events import (
    IngestDone,
    IngestError,
    IngestEvent,
    IngestProgress,
    IngestStage,
    StageStatus,
)
from core.guards.injection_scan import scan_text
from core.ingest.chunker import split_with_stats
from core.ingest.embedder import embed_in_batches, make_embeddings
from core.ingest.errors import IngestFileError, path_safe
from core.ingest.loaders import load_file
from core.ingest.loaders._common import make_doc_id, source_name
from core.ingest.metadata import extract_api_metadata, extract_doc_metadata
from core.ingest.quarantine import relative_to_data, save_failed, save_flagged
from core.ingest.raw_store import save_raw
from core.logs import get_logger, log_event
from core.logs.run_context import submit_in_context
from core.profiles import ProfileStore, indexing_settings
from core.storage import ChromaVectorStore, SQLiteKeywordStore, SQLiteRecordStore
from core.timeutil import now_ms as _now

STAGES: tuple[IngestStage, ...] = ("received", "loading", "chunking", "embedding", "writing_vectors", "saving")


def _collect(paths: list[Path], root: Path | None) -> list[tuple[Path, Path | None]]:
    """Expand folders (recursive, skipping names that start with _ or .) into (file, root) pairs."""
    out: list[tuple[Path, Path | None]] = []
    for p in paths:
        p = Path(p)
        if p.is_dir():
            files = sorted(f for f in p.rglob("*") if f.is_file())
            for f in files:
                rel = f.relative_to(p).parts
                if any(part.startswith(("_", ".")) for part in rel):
                    continue
                out.append((f, root if root is not None else p))
        else:
            out.append((p, root))
    return out


@dataclass
class IngestStores:
    """The three stores one run writes to."""

    vector: ChromaVectorStore
    records: SQLiteRecordStore
    keywords: SQLiteKeywordStore

    @classmethod
    def default(cls, embeddings: Embeddings, vector=None, records=None, keywords=None) -> "IngestStores":
        """The given stores, with the real ones filled in for any left out."""
        return cls(vector or ChromaVectorStore(embeddings), records or SQLiteRecordStore(),
                   keywords or SQLiteKeywordStore())


@dataclass
class FileResult:
    """What one file added to the run: its indexed chunk count (0 when unchanged or failed) and whether it failed."""

    chunks: int = 0
    failed: bool = False


class _Failure(Exception):
    def __init__(self, stage: IngestStage, code: str, message: str):
        message = path_safe(message)  # library errors name the full path of the file
        super().__init__(message)
        self.stage, self.code, self.message = stage, code, message


_doc_locks: dict[str, threading.Lock] = {}
_doc_locks_guard = threading.Lock()


def _doc_lock(doc_id: str) -> threading.Lock:
    """One lock per document: two runs on the same document take turns from the unchanged-check to the record save."""
    with _doc_locks_guard:
        return _doc_locks.setdefault(doc_id, threading.Lock())


def _pump(events: Iterator[IngestEvent], sink: Callable[[IngestEvent], None]) -> FileResult:
    """Feed every event of a per-file generator to sink and return the generator's result."""
    while True:
        try:
            sink(next(events))
        except StopIteration as stop:
            return stop.value


def _run_parallel(files, process, workers: int, results: list[FileResult]) -> Iterator[IngestEvent]:
    """Run process(path, root) for several files at once; events reach the caller as they arrive (in order per file)
    and each file's result is appended to results."""
    events: queue.Queue = queue.Queue()

    def work(item) -> None:
        results.append(_pump(process(*item), events.put))

    pool = ThreadPoolExecutor(max_workers=workers)
    futures = [submit_in_context(pool, work, item) for item in files]
    try:
        while True:
            try:
                yield events.get(timeout=0.05)
            except queue.Empty:
                if all(f.done() for f in futures):
                    break
        while not events.empty():
            yield events.get()
        for f in futures:
            f.result()  # an unexpected crash in a worker stops the run, as it does one file at a time
    finally:
        pool.shutdown(wait=True, cancel_futures=True)


MAX_STEP_DELAY_S = 5.0


_sleep = time.sleep  # module-local, so tests can stub the slow-motion wait without patching time globally


def clamp_step_delay(value) -> float:
    """A slow-motion delay in seconds, limited to 0..MAX_STEP_DELAY_S (anything unusable means 0)."""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return 0.0
    return 0.0 if math.isnan(v) else min(max(v, 0.0), MAX_STEP_DELAY_S)


def _progress(records: SQLiteRecordStore, run_id: str, delay: float, file: str, stage: IngestStage,
              status: StageStatus, done: int = 0, total: int = 0, message: str = "") -> IngestEvent:
    """Save one stage state and return it as an event, waiting `delay` seconds first in slow-motion runs."""
    records.upsert(
        "ingest_stages",
        {"run_id": run_id, "file": file, "stage": stage, "status": status, "done": done,
         "total": total, "message": message, "updated_at": _now()},
    )
    event = IngestEvent(
        type="ingest_progress",
        data=IngestProgress(file=file, stage=stage, status=status, done=done, total=total, message=message),
    )
    if delay > 0:  # slow motion: only waiting time between events, so a viewer can follow the run
        _sleep(delay)
    return event


class _FileClock:
    """Times one file: logs 'stage done' with the time since the previous stage ended."""

    def __init__(self, run_id: str, source: str):
        self.log, self.run_id, self.source = get_logger("ingest"), run_id, source
        self.file_start = self.stage_start = time.perf_counter()

    def file_ms(self) -> int:
        return round((time.perf_counter() - self.file_start) * 1000)

    def stage_done(self, stage: IngestStage, **fields) -> None:
        now = time.perf_counter()
        log_event(self.log, "INFO", "stage done", run_id=self.run_id, file=self.source, stage=stage,
                  ms=round((now - self.stage_start) * 1000), **fields)
        self.stage_start = now


def _embed_batches(texts: list[str], embeddings: Embeddings, settings: Settings, limiter, emit, on_batch):
    """Embed in a worker thread, yielding emit(done, total) as batches finish; returns the vectors."""
    updates: queue.Queue = queue.Queue()

    def batch_done(done: int, tot: int) -> None:
        updates.put((done, tot))
        on_batch(done, tot)

    with ThreadPoolExecutor(max_workers=1) as runner:
        future = submit_in_context(
            runner, embed_in_batches, embeddings, texts,
            settings.embed_batch_size, settings.embed_max_workers, batch_done, limiter=limiter,
        )
        while True:
            try:
                yield emit(*updates.get(timeout=0.05))
            except queue.Empty:
                if future.done():
                    break
        try:
            vectors = future.result()
        except Exception as exc:
            raise _Failure("embedding", "embedding_failed", str(exc)) from exc
    while not updates.empty():
        yield emit(*updates.get())
    return vectors


def _document_row(existing: dict | None, doc_id: str, source: str, path: Path) -> dict:
    """The document record as it stands (a new one for a first upload), to be saved with another status."""
    old = existing or {}
    return {"doc_id": doc_id, "source": source, "type": old.get("type") or path.suffix.lower().lstrip("."),
            "size": old.get("size"), "sha256": old.get("sha256"), "chunks": old.get("chunks") or 0,
            "indexed_at": old.get("indexed_at"), "error_code": old.get("error_code")}


def _purge_document(stores: IngestStores, doc_id: str, clock: _FileClock, run_id: str, source: str) -> bool:
    """After a failed write the stores may hold a mix of old and new chunks: remove them all, so the document is
    cleanly absent and a retry starts from nothing. True when both stores are clear."""
    try:
        stores.vector.delete_where({"doc_id": doc_id})
        stores.keywords.delete_where(doc_id=doc_id)
        return True
    except Exception as exc:  # noqa: BLE001  the original error is what gets reported
        log_event(clock.log, "ERROR", "could not clear chunks after a failed write", run_id=run_id, file=source, error=str(exc))
        return False


def _record_failure(fail: _Failure, path: Path, file_root: Path | None, run_id: str, source: str, doc_id: str,
                    records: SQLiteRecordStore, clock: _FileClock, purged: bool = False) -> None:
    """Quarantine the file and write the error and failed-document records; none of it may hide the original error."""
    log = clock.log
    failed_rel = None
    try:
        failed_rel = relative_to_data(save_failed(
            run_id, path, file_root, fail.stage, fail.code, fail.message, exc=fail.__cause__ or fail))
    except Exception as exc:  # noqa: BLE001  quarantine must not hide the original error
        log_event(log, "ERROR", "could not save failed file", run_id=run_id, file=source, error=str(exc))
    log_event(log, "ERROR", "file failed", run_id=run_id, file=source, stage=fail.stage,
              code=fail.code, error=fail.message, failed_dir=failed_rel or "", ms=clock.file_ms())
    try:
        records.insert("ingest_errors", {"run_id": run_id, "file": source, "code": fail.code,
                                         "message": fail.message, "at": _now(), "failed_dir": failed_rel,
                                         "stage": fail.stage})
        old = records.get("documents", doc_id) or {}
        records.upsert(
            "documents",
            {"doc_id": doc_id, "source": source, "type": path.suffix.lower().lstrip("."),
             "size": old.get("size"), "sha256": None if purged else old.get("sha256"), "status": "failed",
             "chunks": 0 if purged else old.get("chunks", 0), "last_run_id": run_id,
             "indexed_at": old.get("indexed_at"), "error_code": fail.code},
        )
    except Exception as exc:  # noqa: BLE001  records must not hide the original error
        log_event(log, "ERROR", "could not save error record", run_id=run_id, file=source, error=str(exc))


def ingest_file(
    path: Path,
    file_root: Path | None,
    *,
    run_id: str,
    embeddings: Embeddings,
    stores: IngestStores,
    settings: Settings,
    limiter: threading.BoundedSemaphore,
    force: bool = False,
    delay: float = 0.0,
) -> Iterator[IngestEvent]:
    """One file through every stage, yielding its events; the generator's return value is its FileResult.
    A failed file is quarantined and recorded and ends with a failed event and an error event, never an exception."""
    records = stores.records
    source = source_name(path, file_root)
    doc_id = make_doc_id(source)
    clock = _FileClock(run_id, source)
    log = clock.log
    stage: IngestStage = "received"  # the last stage that started, for an unexpected error

    def report(step: IngestStage, status: StageStatus, *args, **kwargs) -> IngestEvent:
        nonlocal stage
        if status in ("running", "done"):
            stage = step
        return _progress(records, run_id, delay, source, step, status, *args, **kwargs)

    lock = _doc_lock(doc_id)
    lock.acquire()
    try:
        try:
            data = path.read_bytes()
        except OSError as exc:
            raise _Failure("received", "parse_failed", f"cannot read file: {exc.strerror}") from exc
        sha = hashlib.sha256(data).hexdigest()
        yield report("received", "done", message=f"{len(data)} bytes")
        clock.stage_done("received", size=len(data))
        existing = records.get("documents", doc_id)
        if not force and existing and existing["sha256"] == sha and existing["status"] == "indexed":
            for stage in STAGES[1:]:
                yield report(stage, "done", message="unchanged")
            log_event(log, "INFO", "file unchanged", run_id=run_id, file=source, ms=clock.file_ms())
            return FileResult()
        for stage in STAGES[1:]:
            yield report(stage, "waiting")

        yield report("loading", "running")
        try:
            docs = load_file(path, file_root)
        except IngestFileError as exc:
            raise _Failure("loading", exc.code, exc.message) from exc
        yield report("loading", "done", message=f"{len(docs)} section(s)")
        clock.stage_done("loading", sections=len(docs))

        yield report("chunking", "running")
        doc_meta = extract_doc_metadata(docs)
        chunks, skipped = split_with_stats(docs)
        if not chunks:
            raise _Failure("chunking", "empty_file", "file has no text")
        indexed_at = _now()
        for c in chunks:
            c.metadata.update(run_id=run_id, indexed_at=indexed_at, doc_id=doc_id, source=source)
            c.metadata.update({**doc_meta, **extract_api_metadata(c)})
        guards_log = get_logger("guards")
        flagged = []
        for c in chunks:  # one guards line per chunk checked, passed or flagged
            t_scan = time.perf_counter()
            found = scan_text(c.page_content)
            scan_ms = round((time.perf_counter() - t_scan) * 1000, 2)
            if found:
                flagged.append((c, found))
            log_event(guards_log, "WARN" if found else "INFO", "chunk checked", run_id=run_id, file=source,
                      chunk=c.metadata.get("chunk_index"), result="flagged" if found else "pass",
                      rules=",".join(sorted({f.rule for f in found})) or "-", ms=scan_ms)
        flagged_dir = ""
        if flagged:
            folder = save_flagged(run_id, path, file_root, flagged)
            flagged_dir = relative_to_data(folder)
            records.batch_upsert("ingest_flags", [
                {"run_id": run_id, "file": source, "chunk_index": c.metadata["chunk_index"],
                 "location": c.metadata.get("location"), "rule": f.rule, "excerpt": f.excerpt, "at": _now()}
                for c, found in flagged for f in found])
            log_event(log, "WARN", "chunks flagged", run_id=run_id, file=source, chunks=len(flagged),
                      rules=",".join(sorted({f.rule for _, found in flagged for f in found})),
                      failed_dir=flagged_dir)
            bad = {id(c) for c, _ in flagged}
            chunks = [c for c in chunks if id(c) not in bad]
            if not chunks:
                raise _Failure("chunking", "flagged_content",
                               f"all {len(flagged)} chunk(s) were flagged by the injection scan")
        ids = [f"{doc_id}:{c.metadata['chunk_index']}" for c in chunks]
        note = f"{len(chunks)} chunks"
        if skipped:
            note += f", {skipped} skipped as too short"
        if flagged:
            note += f", {len(flagged)} chunk{'s' if len(flagged) != 1 else ''} flagged, see data/{flagged_dir}"
        yield report("chunking", "done", len(chunks), len(chunks), note)
        clock.stage_done("chunking", chunks=len(chunks), skipped=skipped, flagged=len(flagged))

        total = len(chunks)
        chars = sum(len(c.page_content) for c in chunks)

        def log_batch(done: int, tot: int) -> None:
            log_event(log, "INFO", "embedding batch", run_id=run_id, file=source, done=done, total=tot, chars=chars)

        yield report("embedding", "running", 0, total)
        vectors = yield from _embed_batches(
            [c.page_content for c in chunks], embeddings, settings, limiter,
            lambda done, tot: report("embedding", "running", done, tot), log_batch)
        yield report("embedding", "done", total, total)
        clock.stage_done("embedding", chunks=total)

        yield report("writing_vectors", "running", 0, total)
        try:
            # new chunks first, then the stale ones: a failure never leaves the document with fewer chunks than before
            records.upsert("documents", {**_document_row(existing, doc_id, source, path), "status": "indexing", "last_run_id": run_id})
            stores.vector.upsert_with_vectors(chunks, ids, vectors)
            stores.keywords.upsert(ids, [c.page_content for c in chunks], [c.metadata for c in chunks])
            stores.vector.delete_stale(doc_id, ids)
            stores.keywords.delete_where(doc_id=doc_id, except_ids=ids)
        except Exception as exc:
            raise _Failure("writing_vectors", "write_failed", f"{type(exc).__name__}: {exc}") from exc
        yield report("writing_vectors", "done", total, total)
        clock.stage_done("writing_vectors", chunks=total)

        yield report("saving", "running")
        try:
            records.upsert(
                "documents",
                {"doc_id": doc_id, "source": source, "type": chunks[0].metadata.get("type", path.suffix.lstrip(".")),
                 "size": len(data), "sha256": sha, "status": "indexed", "chunks": total,
                 "last_run_id": run_id, "indexed_at": indexed_at, "error_code": None},
            )
        except Exception as exc:
            raise _Failure("saving", "write_failed", f"{type(exc).__name__}: {exc}") from exc
        try:
            save_raw(run_id, path, file_root)  # keep the original; a failed copy never fails the file
        except OSError as exc:
            log_event(log, "WARN", "could not save raw copy", run_id=run_id, file=source, error=str(exc))
        yield report("saving", "done")
        clock.stage_done("saving")
        log_event(log, "INFO", "file done", run_id=run_id, file=source, chunks=total, ms=clock.file_ms())
        return FileResult(chunks=total)
    except Exception as exc:  # noqa: BLE001  one bad file never stops the rest
        fail = exc if isinstance(exc, _Failure) else _Failure(stage, "unexpected", f"{type(exc).__name__}: {exc}")
        if fail is not exc:
            fail.__cause__ = exc
        purged = fail.code == "write_failed" and _purge_document(stores, doc_id, clock, run_id, source)
        _record_failure(fail, path, file_root, run_id, source, doc_id, records, clock, purged=purged)
        yield report(fail.stage, "failed", message=fail.message)
        yield IngestEvent(type="ingest_error", data=IngestError(file=source, code=fail.code, message=fail.message))
        return FileResult(failed=True)
    finally:
        lock.release()


def run_ingest(
    paths,
    root: str | Path | None = None,
    name: str = "Uploaded files",
    embeddings: Embeddings | None = None,
    vector_store: ChromaVectorStore | None = None,
    record_store: SQLiteRecordStore | None = None,
    keyword_store: SQLiteKeywordStore | None = None,
    force: bool = False,
    run_id: str | None = None,
    step_delay_s: float = 0.0,
    settings: Settings | None = None,
) -> Iterator[IngestEvent]:
    base = settings or get_settings()
    settings = indexing_settings(base)  # env settings with the active profile's chunking and batch values
    log = get_logger("ingest")
    if isinstance(paths, (str, Path)):
        paths = [paths]
    root_path = Path(root) if root is not None else None
    if embeddings is None:
        embeddings = make_embeddings(settings)
    stores = IngestStores.default(embeddings, vector_store, record_store, keyword_store)

    files = _collect([Path(p) for p in paths], root_path)
    run_id = run_id or uuid4().hex[:12]  # a caller (the upload API) may choose it to hand it out before the run starts
    run_start = time.perf_counter()
    stores.records.upsert(
        "ingest_runs",
        {"run_id": run_id, "name": name, "started_at": _now(), "finished_at": None,
         "files": len(files), "chunks": 0, "failed": 0, "status": "running"},
    )
    log_event(log, "INFO", "run started", run_id=run_id, name=name, files=len(files))

    ingest_one = partial(
        ingest_file, run_id=run_id, embeddings=embeddings, stores=stores, settings=settings, force=force,
        delay=clamp_step_delay(step_delay_s),
        limiter=threading.BoundedSemaphore(max(1, settings.embed_max_workers)),  # embedding calls in flight, all files
    )
    results: list[FileResult] = []
    workers = max(1, settings.ingest_file_workers)
    if workers == 1 or len(files) < 2:
        for path, file_root in files:
            results.append((yield from ingest_one(path, file_root)))
    else:
        yield from _run_parallel(files, ingest_one, workers, results)

    total_chunks = sum(r.chunks for r in results)
    failed = sum(r.failed for r in results)
    stores.records.update(
        "ingest_runs", run_id,
        {"finished_at": _now(), "files": len(files), "chunks": total_chunks, "failed": failed, "status": "done"},
    )
    if total_chunks and not failed and (base.db_dir / "profiles.sqlite").exists():  # no profiles yet = env
        try:  # remember what the index was built with, so profiles can tell when they need a re-index
            ProfileStore(settings=base).mark_indexed(settings)
        except Exception as exc:  # noqa: BLE001  never break an ingest run for this
            log_event(log, "WARN", "could not record index settings", run_id=run_id, error=str(exc))
    log_event(log, "INFO", "run finished", run_id=run_id, files=len(files), chunks=total_chunks, failed=failed,
              ms=round((time.perf_counter() - run_start) * 1000))
    yield IngestEvent(type="ingest_done", data=IngestDone(files=len(files), chunks=total_chunks, failed=failed))
