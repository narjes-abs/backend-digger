"""Live ingest endpoints: upload, progress stream (SSE), sources, documents, re-index, remove. No logic lives here."""

import asyncio
import json
import re
import shutil
import threading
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


class ReindexRequest(BaseModel):
    doc_ids: list[str] | None = Field(default=None, max_length=5000)
    files: list[str] | None = Field(default=None, max_length=5000)  # document names, as shown in the tables
    force: bool = False
    slow: bool = False  # slow motion: wait between steps so the run can be watched


class MergeCounts(BaseModel):
    chunks_moved: int = Field(ge=0)
    chunks_dropped: int = Field(ge=0)


class ChunkPair(BaseModel):
    keep_id: str = Field(min_length=1, max_length=300)  # chunk ids, as GET /vectors/map lists them
    drop_id: str = Field(min_length=1, max_length=300)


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


@router.delete("/documents/{doc_id}")
def delete_document(doc_id: str, request: Request):
    if not valid_doc_id(doc_id):
        raise HTTPException(404, "Document not found")
    state = request.app.state
    doc = state.records.get("documents", doc_id)
    if doc is not None and doc["source"] in _live(request).active_files():
        raise HTTPException(409, f"{doc['source']} is being indexed right now; remove it when the run has finished.")
    result = remove_document(doc_id, state.records, state.stores.vector, state.stores.keyword)
    get_projector(state.stores.vector).invalidate()  # the map must not show the removed chunks
    if result is None:
        raise HTTPException(404, "Document not found")
    return result


@router.post("/documents/merge")
def merge(body: MergeRequest, request: Request):
    """Keep one document, drop the other: its duplicate chunks go, its unique chunks move to the kept document."""
    if not (valid_doc_id(body.keep_id) and valid_doc_id(body.drop_id)):
        raise HTTPException(404, "Document not found")
    if not body.dry_run and body.expected is None:
        raise HTTPException(422, "Preview first: send `expected` with the chunks_moved and chunks_dropped it returned.")
    state = request.app.state
    for doc_id in (body.keep_id, body.drop_id):
        doc = state.records.get("documents", doc_id)
        if doc is not None and doc["source"] in _live(request).active_files():
            raise HTTPException(409, f"{doc['source']} is being indexed right now; merge when the run has finished.")
    locks = [_doc_lock(i) for i in sorted({body.keep_id, body.drop_id})]
    for lock in locks:
        if not lock.acquire(blocking=False):
            raise HTTPException(409, "A document is being written right now; try again in a moment.")
    try:
        try:
            plan, keep_chunks, drop_chunks = plan_merge(body.keep_id, body.drop_id, state.records, state.stores.vector)
        except MergeError as e:
            raise HTTPException(404 if e.code == "not_found" else 422, str(e)) from e
        counts = plan.counts()
        if body.dry_run:
            return {"dry_run": True, **counts}
        if (body.expected.chunks_moved, body.expected.chunks_dropped) != (counts["chunks_moved"], counts["chunks_dropped"]):
            raise HTTPException(409, "The documents changed since the preview. Preview again.")
        try:
            result = merge_documents(plan, keep_chunks, drop_chunks, state.records, state.stores.vector, state.stores.keyword)
            get_projector(state.stores.vector).invalidate()
        except Exception as e:
            get_projector(state.stores.vector).invalidate()
            raise HTTPException(500, f"The merge stopped half way; {plan.drop_name} is still there and running the merge again finishes it.") from e
        return {"dry_run": False, **result}
    finally:
        for lock in locks:
            lock.release()


@router.post("/chunks/dedupe")
def dedupe(body: ChunkDedupeRequest, request: Request):
    """Remove or merge near-identical chunk pairs. Preview first; a real run must echo the preview's count."""
    if not body.dry_run and body.expected_removed is None:
        raise HTTPException(422, "Preview first: send `expected_removed` with the chunks_removed it returned.")
    state = request.app.state
    pairs = [(p.keep_id, p.drop_id) for p in body.pairs]
    doc_ids = sorted({i.rsplit(":", 1)[0] for p in pairs for i in p})
    if not all(valid_doc_id(d) for d in doc_ids):
        raise HTTPException(404, "Chunk not found")
    active = _live(request).active_files()
    for doc_id in doc_ids:
        doc = state.records.get("documents", doc_id)
        if doc is not None and doc["source"] in active:
            raise HTTPException(409, f"{doc['source']} is being indexed right now; try again when the run has finished.")
    locks = [_doc_lock(d) for d in doc_ids]
    taken = []
    try:
        for lock in locks:
            if not lock.acquire(blocking=False):
                raise HTTPException(409, "A document is being written right now; try again in a moment.")
            taken.append(lock)
        try:
            plan = dedupe_chunks(body.action, pairs, state.records, state.stores.vector, state.stores.keyword, dry_run=True)
        except DedupeError as e:
            raise HTTPException(422, str(e)) from e
        if body.dry_run:
            return plan
        if body.expected_removed != plan["chunks_removed"]:
            raise HTTPException(409, "The chunks changed since the preview. Preview again.")
        try:
            return dedupe_chunks(body.action, pairs, state.records, state.stores.vector, state.stores.keyword, dry_run=False)
        finally:
            get_projector(state.stores.vector).invalidate()
    finally:
        for lock in taken:
            lock.release()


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
