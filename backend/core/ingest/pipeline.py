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
import queue
import threading
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

from langchain_core.embeddings import Embeddings

from core.config import get_settings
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
from core.ingest.errors import IngestFileError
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


class _Failure(Exception):
    def __init__(self, stage: IngestStage, code: str, message: str):
        super().__init__(message)
        self.stage, self.code, self.message = stage, code, message


def _run_parallel(files, process, workers: int) -> Iterator[IngestEvent]:
    """Run process(path, root) for several files at once; events reach the caller as they arrive (in order per file)."""
    events: queue.Queue = queue.Queue()

    def work(item) -> None:
        for event in process(*item):
            events.put(event)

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


def clamp_step_delay(value) -> float:
    """A slow-motion delay in seconds, limited to 0..MAX_STEP_DELAY_S (anything unusable means 0)."""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return 0.0
    return 0.0 if v != v else min(max(v, 0.0), MAX_STEP_DELAY_S)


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
) -> Iterator[IngestEvent]:
    settings = indexing_settings()  # env settings with the active profile's chunking and batch values
    log = get_logger("ingest")
    if isinstance(paths, (str, Path)):
        paths = [paths]
    root_path = Path(root) if root is not None else None
    if embeddings is None:
        embeddings = make_embeddings(settings)
    vector_store = vector_store or ChromaVectorStore(embeddings)
    record_store = record_store or SQLiteRecordStore()
    keyword_store = keyword_store or SQLiteKeywordStore()

    files = _collect([Path(p) for p in paths], root_path)
    run_id = run_id or uuid4().hex[:12]  # a caller (the upload API) may choose it to hand it out before the run starts
    run_start = time.perf_counter()
    delay = clamp_step_delay(step_delay_s)
    record_store.upsert(
        "ingest_runs",
        {"run_id": run_id, "name": name, "started_at": _now(), "finished_at": None,
         "files": len(files), "chunks": 0, "failed": 0, "status": "running"},
    )
    log_event(log, "INFO", "run started", run_id=run_id, name=name, files=len(files))

    def progress(file: str, stage: IngestStage, status: StageStatus, done: int = 0, total: int = 0, message: str = ""):
        record_store.upsert(
            "ingest_stages",
            {"run_id": run_id, "file": file, "stage": stage, "status": status, "done": done,
             "total": total, "message": message, "updated_at": _now()},
        )
        event = IngestEvent(
            type="ingest_progress",
            data=IngestProgress(file=file, stage=stage, status=status, done=done, total=total, message=message),
        )
        if delay > 0:  # slow motion: only waiting time between events, so a viewer can follow the run
            time.sleep(delay)
        return event

    total_chunks = 0
    failed = 0
    stats_lock = threading.Lock()
    limiter = threading.BoundedSemaphore(max(1, settings.embed_max_workers))  # embedding calls in flight, all files

    def process(path: Path, file_root: Path | None) -> Iterator[IngestEvent]:
        nonlocal total_chunks, failed
        source = source_name(path, file_root)
        doc_id = make_doc_id(source)
        file_start = time.perf_counter()
        stage_start = file_start

        def finish(stage: IngestStage, _source: str = source, **fields):
            nonlocal stage_start
            now = time.perf_counter()
            log_event(log, "INFO", "stage done", run_id=run_id, file=_source, stage=stage,
                      ms=round((now - stage_start) * 1000), **fields)
            stage_start = now

        try:
            try:
                data = path.read_bytes()
            except OSError as exc:
                raise _Failure("received", "parse_failed", f"cannot read file: {exc.strerror}") from exc
            sha = hashlib.sha256(data).hexdigest()
            yield progress(source, "received", "done", message=f"{len(data)} bytes")
            finish("received", size=len(data))
            existing = record_store.get("documents", doc_id)
            if not force and existing and existing["sha256"] == sha and existing["status"] == "indexed":
                for stage in STAGES[1:]:
                    yield progress(source, stage, "done", message="unchanged")
                log_event(log, "INFO", "file unchanged", run_id=run_id, file=source,
                          ms=round((time.perf_counter() - file_start) * 1000))
                return
            for stage in STAGES[1:]:
                yield progress(source, stage, "waiting")

            yield progress(source, "loading", "running")
            try:
                docs = load_file(path, file_root)
            except IngestFileError as exc:
                raise _Failure("loading", exc.code, exc.message) from exc
            yield progress(source, "loading", "done", message=f"{len(docs)} section(s)")
            finish("loading", sections=len(docs))

            yield progress(source, "chunking", "running")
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
                record_store.batch_upsert("ingest_flags", [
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
            yield progress(source, "chunking", "done", len(chunks), len(chunks), note)
            finish("chunking", chunks=len(chunks), skipped=skipped, flagged=len(flagged))

            total = len(chunks)
            yield progress(source, "embedding", "running", 0, total)
            updates: queue.Queue = queue.Queue()

            chars = sum(len(c.page_content) for c in chunks)

            def on_batch(done: int, tot: int, _q=updates, _source: str = source, _chars: int = chars) -> None:
                _q.put((done, tot))
                log_event(log, "INFO", "embedding batch", run_id=run_id, file=_source, done=done, total=tot,
                          chars=_chars)

            with ThreadPoolExecutor(max_workers=1) as runner:
                future = submit_in_context(
                    runner, embed_in_batches, embeddings, [c.page_content for c in chunks],
                    settings.embed_batch_size, settings.embed_max_workers, on_batch, limiter=limiter,
                )
                while True:
                    try:
                        done_n, tot_n = updates.get(timeout=0.05)
                        yield progress(source, "embedding", "running", done_n, tot_n)
                    except queue.Empty:
                        if future.done():
                            break
                try:
                    vectors = future.result()
                except Exception as exc:
                    raise _Failure("embedding", "embedding_failed", str(exc)) from exc
            while not updates.empty():
                done_n, tot_n = updates.get()
                yield progress(source, "embedding", "running", done_n, tot_n)
            yield progress(source, "embedding", "done", total, total)
            finish("embedding", chunks=total)

            yield progress(source, "writing_vectors", "running", 0, total)
            try:
                vector_store.delete_where({"doc_id": doc_id})
                keyword_store.delete_where(doc_id=doc_id)
                vector_store.upsert_with_vectors(chunks, ids, vectors)
                keyword_store.upsert(ids, [c.page_content for c in chunks], [c.metadata for c in chunks])
            except Exception as exc:
                raise _Failure("writing_vectors", "write_failed", f"{type(exc).__name__}: {exc}") from exc
            yield progress(source, "writing_vectors", "done", total, total)
            finish("writing_vectors", chunks=total)

            yield progress(source, "saving", "running")
            try:
                record_store.upsert(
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
            yield progress(source, "saving", "done")
            finish("saving")
            with stats_lock:
                total_chunks += total
            log_event(log, "INFO", "file done", run_id=run_id, file=source, chunks=total,
                      ms=round((time.perf_counter() - file_start) * 1000))
        except _Failure as fail:
            with stats_lock:
                failed += 1
            failed_rel = None
            try:
                failed_rel = relative_to_data(save_failed(
                    run_id, path, file_root, fail.stage, fail.code, fail.message, exc=fail.__cause__ or fail))
            except Exception as exc:  # noqa: BLE001  quarantine must not hide the original error
                log_event(log, "ERROR", "could not save failed file", run_id=run_id, file=source, error=str(exc))
            log_event(log, "ERROR", "file failed", run_id=run_id, file=source, stage=fail.stage,
                      code=fail.code, error=fail.message, failed_dir=failed_rel or "",
                      ms=round((time.perf_counter() - file_start) * 1000))
            at = _now()
            try:
                record_store.insert("ingest_errors", {"run_id": run_id, "file": source, "code": fail.code,
                                                      "message": fail.message, "at": at, "failed_dir": failed_rel,
                                                      "stage": fail.stage})
                old = record_store.get("documents", doc_id) or {}
                record_store.upsert(
                    "documents",
                    {"doc_id": doc_id, "source": source, "type": path.suffix.lower().lstrip("."),
                     "size": old.get("size"), "sha256": old.get("sha256"), "status": "failed",
                     "chunks": old.get("chunks", 0), "last_run_id": run_id,
                     "indexed_at": old.get("indexed_at"), "error_code": fail.code},
                )
            except Exception as exc:  # noqa: BLE001  records must not hide the original error
                log_event(log, "ERROR", "could not save error record", run_id=run_id, file=source, error=str(exc))
            yield progress(source, fail.stage, "failed", message=fail.message)
            yield IngestEvent(type="ingest_error", data=IngestError(file=source, code=fail.code, message=fail.message))

    workers = max(1, settings.ingest_file_workers)
    if workers == 1 or len(files) < 2:
        for path, file_root in files:
            yield from process(path, file_root)
    else:
        yield from _run_parallel(files, process, workers)

    record_store.update(
        "ingest_runs", run_id,
        {"finished_at": _now(), "files": len(files), "chunks": total_chunks, "failed": failed, "status": "done"},
    )
    if total_chunks and not failed and (get_settings().db_dir / "profiles.sqlite").exists():  # no profiles yet = env
        try:  # remember what the index was built with, so profiles can tell when they need a re-index
            ProfileStore(settings=get_settings()).mark_indexed(settings)
        except Exception as exc:  # noqa: BLE001  never break an ingest run for this
            log_event(log, "WARN", "could not record index settings", run_id=run_id, error=str(exc))
    log_event(log, "INFO", "run finished", run_id=run_id, files=len(files), chunks=total_chunks, failed=failed,
              ms=round((time.perf_counter() - run_start) * 1000))
    yield IngestEvent(type="ingest_done", data=IngestDone(files=len(files), chunks=total_chunks, failed=failed))
