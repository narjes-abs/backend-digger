"""Live ingest endpoints: upload, progress stream (SSE), sources, documents, re-index, remove. No logic lives here."""

import asyncio
import json
import re
import shutil
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager, nullcontext
from pathlib import Path
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator

from core.config import get_settings
from core.ingest.catalog import (
    DEFAULT_SOURCE,
    list_documents,
    list_sources,
    remove_document,
    valid_doc_id,
)
from core.ingest.live import Job, LiveRuns, replay_events
from core.ingest.loaders import LOADERS
from core.ingest.dedupe import DedupeError, dedupe_chunks
from core.ingest.dedupe_jobs import (
    ChunkPair,
    ChunksItem,
    DedupeJobRequest,
    DedupeJobs,
    Item,
    ItemFailed,
    ItemOutcome,
    JobBusy,
    MergeCounts,
    MergeDocumentsItem,
    RemoveDocumentItem,
)
from core.ingest.flags import FlagError, delete_flag, release_flag
from core.ingest.loaders._common import make_doc_id
from core.ingest.merge import MergeError, merge_documents, plan_merge
from core.ingest.pipeline import _doc_lock
from core.retrieval.projection import get_projector
from core.ingest.reindex import ReindexRejected, discard_jobs, plan_reindex, staging_dir
from core.ingest.remove_folder import Dirs, check_folder_name, plan_folder_removal, remove_folder

router = APIRouter(prefix="/ingest", tags=["ingest"])

MAX_FILES = 100
SLOW_STEP_DELAY_S = 1.2
_CHUNK = 1024 * 1024
_NAME_BAD = re.compile(r"[\x00-\x1f\x7f]")
_live_lock = threading.Lock()
LOCK_ATTEMPTS = 20  # a dedupe job waits for a busy document: this many tries, LOCK_PAUSE_S apart
LOCK_PAUSE_S = 0.5


class ReindexRequest(BaseModel):
    doc_ids: list[str] | None = Field(default=None, max_length=5000)
    files: list[str] | None = Field(default=None, max_length=5000)  # document names, as shown in the tables
    force: bool = False
    slow: bool = False  # slow motion: wait between steps so the run can be watched


class ChunkDedupeRequest(BaseModel):
    action: str  # "remove" (delete the drop chunk) or "merge" (keep both texts in the keep chunk)
    pairs: list[ChunkPair] = Field(min_length=1, max_length=5000)
    dry_run: bool = True
    expected_removed: int | None = Field(default=None, ge=0)  # a real run echoes chunks_removed of its preview


class FlagRef(BaseModel):
    file: str = Field(min_length=1, max_length=500)  # document name, as listed by GET /ingest/flags
    chunk_index: int = Field(ge=0)


class MergeRequest(BaseModel):
    keep_id: str
    drop_id: str
    dry_run: bool = True  # preview: counts only, nothing is written
    expected: MergeCounts | None = None  # a real merge must echo the counts of the preview it was confirmed on


def _live(request: Request) -> LiveRuns:
    with _live_lock:
        live = getattr(request.app.state, "live_runs", None)
        if live is None:
            live = request.app.state.live_runs = LiveRuns()
    return live


def _submit(request: Request, jobs: list[Job]) -> None:
    state = request.app.state
    embeddings = getattr(state, "ingest_embeddings", None) or state.stores.vector._chroma.embeddings
    with state.removals.lock:  # a removal claims its folder under this lock, so no run starts as it begins
        folder = state.removals.removing(f for j in jobs for f in j.files)
        if folder is not None:
            raise HTTPException(409, f"{folder} is being removed right now; try again when the removal has finished.")
        _live(request).submit(jobs, embeddings, state.stores.vector, state.stores.keyword, state.records)


def clean_filename(raw: str | None) -> str:
    """The bare file name of an upload: no folders, no control characters. '' when nothing usable is left."""
    name = (raw or "").replace("\\", "/").split("/")[-1]
    name = _NAME_BAD.sub("", name).strip()
    return "" if name in ("", ".", "..") else name[:200]


def _inside(root: Path, target: Path) -> bool:
    return target.resolve().is_relative_to(root.resolve())


@router.post("/upload", status_code=202)
async def upload(request: Request, files: Annotated[list[UploadFile], File()], slow: bool = Query(False)):
    settings = get_settings()
    if not files:
        raise HTTPException(422, "No files were sent.")
    if len(files) > MAX_FILES:
        raise HTTPException(422, f"Too many files at once (at most {MAX_FILES}).")
    supported = ", ".join(sorted(e.lstrip(".") for e in LOADERS))
    names: list[str] = []
    for f in files:
        name = clean_filename(f.filename)
        if not name:
            raise HTTPException(422, "A file has no usable name.")
        if Path(name).suffix.lower() not in LOADERS:
            raise HTTPException(422, f"{name}: unsupported file type '{Path(name).suffix or 'none'}' (use {supported}).")
        if name in names:
            raise HTTPException(422, f"{name} was sent twice in one upload.")
        names.append(name)
    run_id = uuid4().hex[:12]
    folder = staging_dir(run_id)
    limit = settings.max_upload_mb * 1024 * 1024
    try:
        folder.mkdir(parents=True)
        for f, name in zip(files, names, strict=True):
            target = folder / name
            if not _inside(folder, target):
                raise HTTPException(422, f"{name}: not a valid file name.")
            size = 0
            with target.open("wb") as out:
                while chunk := await f.read(_CHUNK):
                    size += len(chunk)
                    if size > limit:
                        raise HTTPException(413, f"{name} is too large (the limit is {settings.max_upload_mb} MB).")
                    out.write(chunk)
        _submit(request, [Job(run_id, DEFAULT_SOURCE, [folder / n for n in names], folder, names, cleanup=folder,
                          step_delay_s=SLOW_STEP_DELAY_S if slow else 0.0)])
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    return {"run_id": run_id, "files": names}


def _sse(event: dict) -> str:
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n"


@router.get("/runs/{run_id}/events")
async def run_events(run_id: str, request: Request):
    """Server-Sent Events of one run from its start (a late client gets everything so far); ends after `ingest_done`."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", run_id):
        raise HTTPException(404, "Run not found")
    live = _live(request)
    if live.get(run_id) is None:
        replay = await asyncio.to_thread(replay_events, request.app.state.records, run_id)
        if replay is None:
            raise HTTPException(404, "Run not found")

        async def from_records():
            for e in replay:
                yield _sse(e)

        return StreamingResponse(from_records(), media_type="text/event-stream", headers=_SSE_HEADERS)

    async def from_live():
        sent, idle = 0, 0
        while True:
            snap = live.snapshot(run_id, sent)
            if snap is None:
                return
            events, finished = snap
            for e in events:
                yield _sse(e)
            sent += len(events)
            if finished and not events:
                return
            idle = 0 if events else idle + 1
            if idle and idle % 100 == 0:  # about every 15 s: keep proxies from closing a quiet stream
                yield ": keep-alive\n\n"
            await asyncio.sleep(0.15)

    return StreamingResponse(from_live(), media_type="text/event-stream", headers=_SSE_HEADERS)


_SSE_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"}


@router.get("/sources")
def sources(request: Request):
    return list_sources(request.app.state.records, _live(request).active_files())


@router.get("/documents")
def documents(request: Request, status: str | None = Query(None, max_length=20)):
    return list_documents(request.app.state.records, status, _live(request).active_files())


@router.post("/reindex", status_code=202)
def reindex(body: ReindexRequest, request: Request):
    try:
        plan = plan_reindex(request.app.state.records, body.doc_ids, body.files, body.force, SLOW_STEP_DELAY_S if body.slow else 0.0)
    except ReindexRejected as e:
        raise HTTPException(404 if e.not_found else 422, str(e)) from None
    jobs = plan.jobs
    try:
        _submit(request, jobs)
    except BaseException:
        discard_jobs(jobs)
        raise
    return {"run_id": jobs[0].run_id, "run_ids": [j.run_id for j in jobs],
            "files": [f for j in jobs for f in j.files], "skipped": plan.skipped}


def _refuse_while_indexing(state, active: set[str], doc_ids, then: str) -> None:
    for doc_id in doc_ids:
        doc = state.records.get("documents", doc_id)
        if doc is not None and doc["source"] in active:
            raise HTTPException(409, f"{doc['source']} is being indexed right now; {then} when the run has finished.")


@contextmanager
def _doc_locks(doc_ids, attempts: int = 1) -> Iterator[None]:
    """Hold the write lock of every document (in order); a busy one is retried `attempts` times, then 409."""
    taken = []
    try:
        for doc_id in doc_ids:
            lock = _doc_lock(doc_id)
            for n in range(attempts):
                if lock.acquire(blocking=False):
                    taken.append(lock)
                    break
                if n + 1 < attempts:
                    time.sleep(LOCK_PAUSE_S)
            else:
                raise HTTPException(409, "A document is being written right now; try again in a moment.")
        yield
    finally:
        for lock in taken:
            lock.release()


def _remove_document(state, active: set[str], doc_id: str) -> dict:
    if not valid_doc_id(doc_id):
        raise HTTPException(404, "Document not found")
    _refuse_while_indexing(state, active, [doc_id], "remove it")
    result = remove_document(doc_id, state.records, state.stores.vector, state.stores.keyword)
    get_projector(state.stores.vector).invalidate()  # the map must not show the removed chunks
    if result is None:
        raise HTTPException(404, "Document not found")
    return result


def _merge_documents(state, active: set[str], keep_id: str, drop_id: str, dry_run: bool, expected: MergeCounts | None,
                     lock_attempts: int = 1) -> dict:
    if not (valid_doc_id(keep_id) and valid_doc_id(drop_id)):
        raise HTTPException(404, "Document not found")
    if not dry_run and expected is None:
        raise HTTPException(422, "Preview first: send `expected` with the chunks_moved and chunks_dropped it returned.")
    _refuse_while_indexing(state, active, (keep_id, drop_id), "merge")
    with nullcontext() if dry_run else _doc_locks(sorted({keep_id, drop_id}), lock_attempts):  # a preview only reads, so previews can overlap
        try:
            plan, keep_chunks, drop_chunks = plan_merge(keep_id, drop_id, state.records, state.stores.vector)
        except MergeError as e:
            raise HTTPException(404 if e.code == "not_found" else 422, str(e)) from e
        counts = plan.counts()
        if dry_run:
            return {"dry_run": True, **counts}
        if (expected.chunks_moved, expected.chunks_dropped) != (counts["chunks_moved"], counts["chunks_dropped"]):
            raise HTTPException(409, "The documents changed since the preview. Preview again.")
        try:
            result = merge_documents(plan, keep_chunks, drop_chunks, state.records, state.stores.vector, state.stores.keyword)
            get_projector(state.stores.vector).invalidate()
        except Exception as e:
            get_projector(state.stores.vector).invalidate()
            raise HTTPException(500, f"The merge stopped half way; {plan.drop_name} is still there and running the merge again finishes it.") from e
        return {"dry_run": False, **result}


def _dedupe_chunks(state, active: set[str], action: str, pairs: list[tuple[str, str]], dry_run: bool,
                   expected_removed: int | None, lock_attempts: int = 1, at_most: bool = False) -> dict:
    """`at_most`: a real run may remove fewer chunks than `expected_removed` (earlier work already took some), never more."""
    if not dry_run and expected_removed is None:
        raise HTTPException(422, "Preview first: send `expected_removed` with the chunks_removed it returned.")
    doc_ids = sorted({i.rsplit(":", 1)[0] for p in pairs for i in p})
    if not all(valid_doc_id(d) for d in doc_ids):
        raise HTTPException(404, "Chunk not found")
    _refuse_while_indexing(state, active, doc_ids, "try again")
    with nullcontext() if dry_run else _doc_locks(doc_ids, lock_attempts):  # a preview only reads, so previews can overlap
        try:
            plan = dedupe_chunks(action, pairs, state.records, state.stores.vector, state.stores.keyword, dry_run=True)
        except DedupeError as e:
            raise HTTPException(422, str(e)) from e
        if dry_run:
            return plan
        changed = plan["chunks_removed"] > expected_removed if at_most else expected_removed != plan["chunks_removed"]
        if changed:
            raise HTTPException(409, "The chunks changed since the preview. Preview again.")
        try:
            return dedupe_chunks(action, pairs, state.records, state.stores.vector, state.stores.keyword, dry_run=False)
        finally:
            get_projector(state.stores.vector).invalidate()


@router.delete("/documents/{doc_id}")
def delete_document(doc_id: str, request: Request):
    return _remove_document(request.app.state, _live(request).active_files(), doc_id)


@router.post("/documents/merge")
def merge(body: MergeRequest, request: Request):
    """Keep one document, drop the other: its duplicate chunks go, its unique chunks move to the kept document."""
    return _merge_documents(request.app.state, _live(request).active_files(), body.keep_id, body.drop_id, body.dry_run, body.expected)


@router.post("/chunks/dedupe")
def dedupe(body: ChunkDedupeRequest, request: Request):
    """Remove or merge near-identical chunk pairs. Preview first; a real run must echo the preview's count."""
    pairs = [(p.keep_id, p.drop_id) for p in body.pairs]
    return _dedupe_chunks(request.app.state, _live(request).active_files(), body.action, pairs, body.dry_run, body.expected_removed)


def _dedupe_jobs(request: Request) -> DedupeJobs:
    with _live_lock:
        jobs = getattr(request.app.state, "dedupe_jobs", None)
        if jobs is None:
            jobs = request.app.state.dedupe_jobs = DedupeJobs()
    return jobs


def _job_executor(state, live: LiveRuns) -> Callable[[Item], ItemOutcome]:
    """Run one job item through the same helpers as the single endpoints; a refusal becomes the item's failure message."""
    def execute(item: Item) -> ItemOutcome:
        active = live.active_files()  # fresh for every item: a run may have started since the last one
        try:
            if isinstance(item, RemoveDocumentItem):
                _remove_document(state, active, item.doc_id)
                return ItemOutcome(removed_doc_ids=[item.doc_id])
            if isinstance(item, MergeDocumentsItem):
                _merge_documents(state, active, item.keep_id, item.drop_id, False, item.expected, LOCK_ATTEMPTS)
                return ItemOutcome(removed_doc_ids=[item.drop_id])
            pairs = [(p.keep_id, p.drop_id) for p in item.pairs]
            result = _dedupe_chunks(state, active, item.action, pairs, False, item.expected_removed, LOCK_ATTEMPTS, at_most=True)
            return ItemOutcome(removed_chunk_ids=list(result["removed_ids"]))
        except HTTPException as e:
            raise ItemFailed(str(e.detail)) from e
    return execute


@router.post("/dedupe-jobs", status_code=202)
def start_dedupe_job(body: DedupeJobRequest, request: Request):
    """Accept the owner's duplicates selection as one background job; poll GET /ingest/dedupe-jobs/{id}."""
    for item in body.items:
        if isinstance(item, RemoveDocumentItem) and not valid_doc_id(item.doc_id):
            raise HTTPException(404, "Document not found")
        if isinstance(item, MergeDocumentsItem) and not (valid_doc_id(item.keep_id) and valid_doc_id(item.drop_id)):
            raise HTTPException(404, "Document not found")
        if isinstance(item, ChunksItem) and not all(
                valid_doc_id(i.rsplit(":", 1)[0]) for p in item.pairs for i in (p.keep_id, p.drop_id)):
            raise HTTPException(404, "Chunk not found")
    try:
        return _dedupe_jobs(request).submit(body.items, _job_executor(request.app.state, _live(request)))
    except JobBusy as e:
        raise HTTPException(409, str(e), headers={"X-Job-Id": e.job_id}) from None


@router.get("/dedupe-jobs/active")
def active_dedupe_job(request: Request):
    return _dedupe_jobs(request).active()


@router.get("/dedupe-jobs/{job_id}")
def dedupe_job(job_id: str, request: Request):
    job = _dedupe_jobs(request).get(job_id)
    if job is None:
        raise HTTPException(404, "Job not found")
    return job


def _flag_action(body: FlagRef, request: Request, act):
    state = request.app.state
    if body.file in _live(request).active_files():
        raise HTTPException(409, f"{body.file} is being indexed right now; try again when the run has finished.")
    lock = _doc_lock(make_doc_id(body.file))
    if not lock.acquire(blocking=False):
        raise HTTPException(409, "A document is being written right now; try again in a moment.")
    try:
        result = act(state)
        get_projector(state.stores.vector).invalidate()
        return result
    except FlagError as e:
        raise HTTPException(404 if e.code == "not_found" else 409 if e.code == "stale" else 422, str(e)) from e
    finally:
        lock.release()


@router.post("/flags/release")
def release_flagged(body: FlagRef, request: Request):
    """Put one flagged chunk into the index anyway (the owner judged it safe)."""
    def act(state):
        embeddings = getattr(state, "ingest_embeddings", None) or state.stores.vector._chroma.embeddings
        return release_flag(body.file, body.chunk_index, state.records, state.stores.vector, state.stores.keyword, embeddings)
    return _flag_action(body, request, act)


@router.post("/flags/delete")
def delete_flagged(body: FlagRef, request: Request):
    """Drop one flagged chunk: its flag is cleared, it stays out of the index."""
    return _flag_action(body, request, lambda state: delete_flag(body.file, body.chunk_index, state.records))


class RemovalCounts(BaseModel):
    documents: int = Field(ge=0)
    chunks: int = Field(ge=0)


class RemoveFolderRequest(BaseModel):
    name: str
    confirm_name: str  # the developer types the folder name again
    expected: RemovalCounts  # the counts of the preview this removal was confirmed on

    @field_validator("name")
    @classmethod
    def _valid_name(cls, v: str) -> str:
        return check_folder_name(v)


def _removal_plan(request: Request, name: str):
    state = request.app.state
    return plan_folder_removal(name, state.records, state.stores.vector, state.stores.keyword, Dirs.from_settings(),
                               _live(request).active_files())


@router.get("/folders/removal-preview")
def folder_removal_preview(request: Request, name: str = Query(min_length=1, max_length=200)):
    """What removing the folder `name` would delete, in counts. Nothing is written."""
    plan = _removal_plan(request, check_folder_name(name))
    if plan.empty:
        raise HTTPException(404, "Nothing is stored for this folder.")
    return plan.counts()


@router.post("/folders/remove", status_code=202)
def remove_folder_everywhere(body: RemoveFolderRequest, request: Request):
    """Remove one whole folder from every store as a background job; poll `GET /jobs/{job_id}`. Cannot be undone."""
    if body.confirm_name != body.name:
        raise HTTPException(422, "Type the folder name exactly to confirm.")
    state = request.app.state
    refused = state.removals.claim(body.name, _live(request).active_files())
    if refused:
        raise HTTPException(409, refused)
    try:
        plan = _removal_plan(request, body.name)
        if plan.empty:
            raise HTTPException(404, "Nothing is stored for this folder.")
        if plan.blocked:
            raise HTTPException(409, f"{plan.indexing[0]} is being indexed right now; remove the folder when the run has finished.")
        if (len(plan.documents), len(plan.chunk_ids)) != (body.expected.documents, body.expected.chunks):
            raise HTTPException(409, "The folder changed since the preview. Preview again.")

        def work(progress):
            try:
                return remove_folder(plan, state.records, state.stores.vector, state.stores.keyword,
                                     get_projector(state.stores.vector), progress)
            finally:
                state.removals.release(body.name)

        job = state.jobs.submit("remove-folder", work)
    except BaseException:
        state.removals.release(body.name)
        raise
    return {"job_id": job.id}
