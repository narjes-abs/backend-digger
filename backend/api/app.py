"""Thin web wrapper around core: retrieval search, ingest records, failed files. No logic lives here."""

import logging
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, StreamingResponse
from pydantic import BaseModel, Field

from api.auth import AuthUser, require_developer, require_user
from api.chat_privacy import redact_event
from api.origin_guard import OriginGuardMiddleware
from api.routers.analytics import router as analytics_router
from api.routers.assistant import router as assistant_router
from api.routers.feedback import router as feedback_router
from api.routers.ingest_live import router as ingest_live_router
from api.routers.jobs import router as jobs_router
from api.routers.logs import router as logs_router
from api.routers.mockgen import router as mockgen_router
from api.routers.profiles import router as profiles_router
from api.routers.vectors import router as vectors_router
from api.wake import wake_target
from core.agent.chat import chat
from core.config import get_settings
from core.contracts.chat_events import ChatRequest
from core.eval.compare import compare, compare_many, load_for_compare
from core.eval.run_store import EvalRunStore
from core.eval.runner import EvalConfig, RunLimitError, cancel_run, start_run
from core.eval.testset import TestItem, load_testset, save_testset
from core.ingest.failed import list_failed
from core.ingest.feeds import current_flags, list_feeds
from core.ingest.reindex import fail_stale_runs
from core.ingest.remove_folder import FolderRemovals
from core.jobs import JobRegistry
from core.logs import get_logger, log_event
from core.logs.run_context import bind_iter
from core.profiles import ProfileNotFound, resolve_settings
from core.retrieval import SearchMode, SearchReport, Stores, search
from core.retrieval.config_view import config_payload
from core.storage import ChromaVectorStore, SQLiteKeywordStore, SQLiteRecordStore
from core.storage.feedback_store import FeedbackStore
from core.tools._common import set_default_stores

CORS_ORIGINS = list(get_settings().allowed_origins)  # CORS_ORIGINS, comma-separated; each thread branch sets its own frontend port
DEV = [Depends(require_developer)]  # developer-console routes: role "developer" only (403 otherwise, 401 when signed out)
_UNSAFE_TYPES = {".html", ".htm", ".svg", ".xml"}  # never served as something a browser would run


class RunRequest(EvalConfig):
    label: str = Field(default="", max_length=120)
    max_cost_usd: float | None = Field(default=None, gt=0, le=10)  # stop (and fail) the run when the estimate passes this; omitted: Settings.eval_max_cost_usd


class CompareManyRequest(BaseModel):
    run_ids: list[str] = Field(default_factory=list)  # 2-20 ids, checked by load_for_compare (400, not 422)


class SearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=500)
    modes: list[SearchMode] | None = None
    k: int | None = Field(default=None, ge=1, le=50)
    filters: dict[str, Any] | None = None
    profile_id: str | None = None  # pipeline profile (default: the active one)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Create the stores once. RETRIEVAL_FAKE=1 -> fake embeddings and the *_fake stores (tests, free demos)."""
    settings = get_settings()
    if os.getenv("RETRIEVAL_FAKE") == "1":
        from langchain_core.embeddings import DeterministicFakeEmbedding

        emb = DeterministicFakeEmbedding(size=256)
        vector = ChromaVectorStore(emb, settings.db_dir / "chroma", "chunks_fake")
        keyword = SQLiteKeywordStore(settings.db_dir / "keywords_fake.sqlite")
        records = SQLiteRecordStore(settings.db_dir / "records_fake.sqlite")
    else:
        from core.ingest.embedder import make_embeddings

        vector = ChromaVectorStore(make_embeddings(settings))
        keyword = SQLiteKeywordStore()
        records = SQLiteRecordStore()
    app.state.stores = Stores(vector, keyword)
    app.state.records = records
    set_default_stores(app.state.stores)  # the agent's tools share these stores (one Chroma client per process)
    # the agent and chat model are built on the first /chat call, so the API starts without an API key
    app.state.chat_kwargs = {"keyword": keyword, "records": records}
    app.state.eval_runs = EvalRunStore(settings.db_dir / ("eval_fake.sqlite" if os.getenv("RETRIEVAL_FAKE") == "1" else "eval.sqlite"))
    app.state.eval_runs.fail_stale()
    fail_stale_runs(records)  # ingest runs of a stopped process: nothing is active in this one yet
    # one file in fake mode too: chat turns and POST /feedback always write <db_dir>/feedback.sqlite
    app.state.feedback = FeedbackStore(settings.db_dir / "feedback.sqlite")
    try:
        yield
    finally:
        set_default_stores(None)
        keyword.close()
        records.close()


def create_app() -> FastAPI:
    app = FastAPI(title="Backend Digger API", lifespan=lifespan)
    app.state.jobs = JobRegistry()
    app.state.removals = FolderRemovals()
    app.add_middleware(OriginGuardMiddleware, allowed_origins=CORS_ORIGINS)  # added first, so CORS stays outside it
    app.add_middleware(CORSMiddleware, allow_origins=CORS_ORIGINS, allow_methods=["GET", "POST", "PUT", "DELETE"], allow_headers=["*"],
                       expose_headers=["X-Job-Id"])  # the id of a running duplicates job, sent with its 409

    @app.exception_handler(ValueError)
    async def _bad_value(_: Request, exc: ValueError):
        return JSONResponse(status_code=422, content={"detail": str(exc)})

    @app.exception_handler(Exception)
    async def _unexpected(_: Request, exc: Exception):
        logging.getLogger("backend_digger.api").exception("unhandled error")
        return JSONResponse(status_code=500, content={"detail": f"Something went wrong ({type(exc).__name__})."})

    @app.get("/health")
    def health():
        return {"status": "ok"}

    @app.get("/wake", include_in_schema=False)
    def wake(return_: str | None = Query(None, alias="return")):
        """A scaled-to-zero backend is up once this runs: send the browser back to the page with woke=1 added."""
        target = wake_target(return_, CORS_ORIGINS)  # read at call time: the allowed frontend origins
        if target is None:
            raise HTTPException(status_code=400, detail="return must be one of the allowed frontend origins.")
        return RedirectResponse(target, status_code=302)

    @app.get("/retrieval/config", dependencies=DEV)
    def retrieval_config(profile_id: str | None = None):
        try:
            s = resolve_settings(profile_id)  # the given profile, else the active one
        except ProfileNotFound:
            raise HTTPException(status_code=404, detail=f"profile not found: {profile_id}")
        return config_payload(s)

    @app.post("/retrieval/search", response_model=SearchReport, dependencies=DEV)
    def retrieval_search(body: SearchRequest, request: Request):
        return search(body.query, body.modes, body.k, body.filters, stores=request.app.state.stores, profile_id=body.profile_id)

    @app.post("/chat")
    def chat_stream(body: ChatRequest, request: Request, user: AuthUser = Depends(require_user)):
        """Server-Sent Events: one contract event as JSON per `data:` line, ending with `done`."""
        kwargs = dict(request.app.state.chat_kwargs)
        events = bind_iter(_sse(body, kwargs, user.role), body.session_id, "Search", "user")  # log lines carry the run
        return StreamingResponse(
            events, media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"})

    @app.get("/ingest/runs", dependencies=DEV)
    def ingest_runs(request: Request):
        return request.app.state.records.query("ingest_runs", order_by="started_at DESC")

    @app.get("/ingest/feeds", dependencies=DEV)
    def ingest_feeds(
        request: Request,
        limit: int = Query(20, ge=1, le=200),
        offset: int = Query(0, ge=0),
        files_limit: int = Query(50, ge=1, le=1000),
    ):
        return list_feeds(request.app.state.records, limit, offset, files_limit)

    @app.get("/ingest/flags", dependencies=DEV)
    def ingest_flags(request: Request):
        """Read-only: the chunks the safety scan flagged and held out of the index (file, chunk_index, rule, excerpt)."""
        return current_flags(request.app.state.records)

    @app.get("/ingest/failed", dependencies=DEV)
    def ingest_failed(request: Request):
        return list_failed(request.app.state.records)

    @app.get("/ingest/failed/file", dependencies=DEV)
    def ingest_failed_file(path: str = Query(min_length=1, max_length=500)):
        return _serve_under(get_settings().failed_dir, path)

    @app.get("/ingest/raw/file", dependencies=DEV)
    def ingest_raw_file(path: str = Query(min_length=1, max_length=500)):
        return _serve_under(get_settings().raw_dir, path)

    @app.get("/eval/testset", dependencies=DEV)
    def eval_testset():
        return [i.model_dump() for i in load_testset()]

    @app.put("/eval/testset", dependencies=DEV)
    def eval_testset_put(items: list[TestItem]):
        return [i.model_dump() for i in save_testset(items)]

    @app.post("/eval/runs", dependencies=DEV)
    def eval_run_start(body: RunRequest, request: Request):
        cfg = EvalConfig(**body.model_dump(exclude={"label", "max_cost_usd"}))
        try:
            run_id = start_run(cfg, body.label, stores=request.app.state.stores, store=request.app.state.eval_runs,
                               max_cost_usd=body.max_cost_usd if body.max_cost_usd is not None else get_settings().eval_max_cost_usd)
        except RunLimitError as exc:
            raise HTTPException(409, str(exc)) from exc
        return {"run_id": run_id}

    @app.get("/eval/runs", dependencies=DEV)
    def eval_runs(request: Request):
        return request.app.state.eval_runs.list()

    @app.get("/eval/runs/{run_id}", dependencies=DEV)
    def eval_run(run_id: str, request: Request):
        run = request.app.state.eval_runs.get(run_id)
        if not run:
            raise HTTPException(404, "Run not found")
        return run

    @app.delete("/eval/runs/{run_id}", dependencies=DEV)
    def eval_run_delete(run_id: str, request: Request):
        run = request.app.state.eval_runs.get(run_id)
        if run and run["status"] == "running":
            raise HTTPException(409, "This run is still running. Cancel it first, then remove it.")
        if not request.app.state.eval_runs.delete(run_id):
            raise HTTPException(404, "Run not found")
        return {"deleted": run_id}

    @app.post("/eval/runs/{run_id}/cancel", dependencies=DEV)
    def eval_run_cancel(run_id: str):
        if not cancel_run(run_id):
            raise HTTPException(404, "No active run with this id")
        return {"cancelling": run_id}

    @app.get("/eval/compare", dependencies=DEV)
    def eval_compare(request: Request, a: str = Query(min_length=1), b: str = Query(min_length=1)):
        store = request.app.state.eval_runs
        ra, rb = store.get(a), store.get(b)
        if not ra or not rb:
            raise HTTPException(404, "Run not found")
        return compare(ra, rb)

    @app.post("/eval/compare-many", dependencies=DEV)
    def eval_compare_many(body: CompareManyRequest, request: Request):
        try:
            runs = load_for_compare(body.run_ids, request.app.state.eval_runs.get)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        return compare_many(runs)

    app.include_router(vectors_router, dependencies=DEV)
    app.include_router(logs_router, dependencies=DEV)
    app.include_router(ingest_live_router, dependencies=DEV)
    app.include_router(jobs_router, dependencies=DEV)
    app.include_router(mockgen_router, dependencies=DEV)
    app.include_router(profiles_router, dependencies=DEV)
    app.include_router(analytics_router, dependencies=DEV)
    app.include_router(assistant_router, dependencies=DEV)
    app.include_router(feedback_router)  # POST /feedback: any signed-in user; GET /feedback: developer (set per route)
    return app


def _sse(body: ChatRequest, kwargs: dict[str, Any], role: str = "user"):
    """Events of one answer as SSE lines; one `api.log` line per request (never the question text)."""
    t0, count, last = time.perf_counter(), 0, "none"
    try:
        for event in chat(body.session_id, body.message, body.focus_id, profile_id=body.profile_id, **kwargs):
            count += 1
            last = event.type if event.type != "error" else f"error:{event.data.code}"
            event = redact_event(event, role)  # users see source types only; developers the full detail
            if event is None:
                continue
            yield f"data: {event.model_dump_json(exclude_none=True)}\n\n"
    finally:
        log_event(get_logger("api"), "INFO", "POST /chat", session=body.session_id, focus=bool(body.focus_id),
                  ms=round((time.perf_counter() - t0) * 1000), events=count, last=last)


def _serve_under(folder: Path, path: str) -> FileResponse:
    """Serve `path` (relative to the data dir) only if it is a file inside `folder`; anything else is a 404."""
    root = folder.resolve()
    try:
        target = (get_settings().data_dir / path).resolve()
    except (ValueError, OSError):
        raise HTTPException(404, "File not found") from None
    if not target.is_relative_to(root) or not target.is_file():  # blocks ../ and absolute paths
        raise HTTPException(404, "File not found")
    media = "application/octet-stream" if target.suffix.lower() in _UNSAFE_TYPES else None
    return FileResponse(target, media_type=media, headers={"X-Content-Type-Options": "nosniff"})


app = create_app()
