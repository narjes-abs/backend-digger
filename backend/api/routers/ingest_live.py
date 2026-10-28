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
from pydantic import BaseModel, Field

from core.config import get_settings
from core.ingest.catalog import (
    DEFAULT_SOURCE,
    find_original,
    list_documents,
    list_sources,
    remove_document,
    valid_doc_id,
)
from core.ingest.live import Job, LiveRuns, replay_events
from core.ingest.loaders import LOADERS
from core.ingest.loaders._common import make_doc_id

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


def _live(request: Request) -> LiveRuns:
    with _live_lock:
        live = getattr(request.app.state, "live_runs", None)
        if live is None:
            live = request.app.state.live_runs = LiveRuns()
    return live


def _submit(request: Request, jobs: list[Job]) -> None:
    state = request.app.state
    embeddings = getattr(state, "ingest_embeddings", None) or state.stores.vector._chroma.embeddings
    _live(request).submit(jobs, embeddings, state.stores.vector, state.stores.keyword, state.records)


def clean_filename(raw: str | None) -> str:
    """The bare file name of an upload: no folders, no control characters. '' when nothing usable is left."""
    name = (raw or "").replace("\\", "/").split("/")[-1]
    name = _NAME_BAD.sub("", name).strip()
    return "" if name in ("", ".", "..") else name[:200]


def _staging(run_id: str) -> Path:
    return get_settings().data_dir / "uploads" / run_id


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
    folder = _staging(run_id)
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
    records = request.app.state.records
    wanted = {*(body.doc_ids or []), *(make_doc_id(f) for f in (body.files or []))}
    bad = [d for d in wanted if not valid_doc_id(d)]
    if bad:
        raise HTTPException(422, "A document id is not valid.")
    docs = [d for d in records.query("documents", order_by="doc_id") if not wanted or d["doc_id"] in wanted]
    if not docs:
        raise HTTPException(404 if wanted else 422, "Document not found." if wanted else "There are no documents to re-index.")
    run_names = {r["run_id"]: r["name"] or DEFAULT_SOURCE for r in records.query("ingest_runs")}
    by_source: dict[str, list[tuple[dict, Path]]] = {}
    skipped = []
    for d in docs:
        original = find_original(d["source"], d.get("last_run_id"))
        if original is None:
            skipped.append({"doc_id": d["doc_id"], "name": d["source"], "reason": "The original file is not kept."})
            continue
        by_source.setdefault(run_names.get(d.get("last_run_id") or "", DEFAULT_SOURCE), []).append((d, original))
    if not by_source:
        raise HTTPException(422, "No original file is kept for the selected documents, so they cannot be re-indexed.")
    jobs: list[Job] = []
    try:
        for name, items in by_source.items():
            run_id = uuid4().hex[:12]
            folder = _staging(run_id)
            folder.mkdir(parents=True)
            paths, sources_ = [], []
            for d, original in items:
                rel = Path(d["source"])
                target = folder / rel
                if rel.is_absolute() or not _inside(folder, target):
                    skipped.append({"doc_id": d["doc_id"], "name": d["source"], "reason": "The file name is not valid."})
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(original, target)
                paths.append(target)
                sources_.append(d["source"])
            jobs.append(Job(run_id, name, paths, folder, sources_, force=body.force, cleanup=folder,
                            step_delay_s=SLOW_STEP_DELAY_S if body.slow else 0.0))
        jobs = [j for j in jobs if j.paths]
        if not jobs:
            raise HTTPException(422, "No original file is kept for the selected documents, so they cannot be re-indexed.")
        _submit(request, jobs)
    except BaseException:
        for j in jobs:
            if j.cleanup:
                shutil.rmtree(j.cleanup, ignore_errors=True)
        raise
    return {"run_id": jobs[0].run_id, "run_ids": [j.run_id for j in jobs],
            "files": [f for j in jobs for f in j.files], "skipped": skipped}


@router.delete("/documents/{doc_id}")
def delete_document(doc_id: str, request: Request):
    if not valid_doc_id(doc_id):
        raise HTTPException(404, "Document not found")
    state = request.app.state
    result = remove_document(doc_id, state.records, state.stores.vector, state.stores.keyword)
    if result is None:
        raise HTTPException(404, "Document not found")
    return result
