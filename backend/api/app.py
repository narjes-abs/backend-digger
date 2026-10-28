"""Thin web wrapper around core: retrieval search, ingest records, failed files. No logic lives here."""

import logging
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from api.routers.analytics import router as analytics_router
from api.routers.assistant import router as assistant_router
from api.routers.feedback import router as feedback_router
from api.routers.ingest_live import router as ingest_live_router
from api.routers.logs import router as logs_router
from api.routers.mockgen import router as mockgen_router
from api.routers.profiles import router as profiles_router
from api.routers.vectors import router as vectors_router
from core.agent.chat import chat
from core.config import get_settings
from core.contracts.chat_events import ChatRequest
from core.eval.compare import compare, compare_many, load_for_compare
from core.eval.run_store import EvalRunStore
from core.eval.runner import EvalConfig, start_run
from core.eval.testset import TestItem, load_testset, save_testset
from core.ingest.feeds import list_feeds
from core.ingest.quarantine import safe_name
from core.llm.registry import models_payload, price
from core.logs import get_logger, log_event
from core.logs.reader import run_index
from core.logs.run_context import bind_iter
from core.profiles import ProfileNotFound, resolve_settings
from core.retrieval import SearchMode, SearchReport, Stores, search
from core.retrieval.modes import default_mode, enabled_modes
from core.storage import ChromaVectorStore, SQLiteKeywordStore, SQLiteRecordStore
from core.storage.feedback_store import FeedbackStore
from core.tools._common import set_default_stores

CORS_ORIGINS = [o.strip() for o in os.environ.get("CORS_ORIGINS", "http://localhost:5173").split(",") if o.strip()]  # comma-separated; each thread branch sets its own frontend port
_UNSAFE_TYPES = {".html", ".htm", ".svg", ".xml"}  # never served as something a browser would run


class RunRequest(EvalConfig):
    label: str = Field(default="", max_length=120)
    max_cost_usd: float | None = Field(default=None, gt=0, le=10)  # stop (and fail) the run when the estimate passes this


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
    app.add_middleware(CORSMiddleware, allow_origins=CORS_ORIGINS, allow_methods=["GET", "POST", "PUT", "DELETE"], allow_headers=["*"])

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

    @app.get("/retrieval/config")
    def retrieval_config(profile_id: str | None = None):
        try:
            s = resolve_settings(profile_id)  # the given profile, else the active one
        except ProfileNotFound:
            raise HTTPException(status_code=404, detail=f"profile not found: {profile_id}")
        chat_in, chat_out = price(s.chat_model)
        judge_in, judge_out = price(s.llm_eval_judge_model, s.chat_model)
        models = models_payload()
        return {
            "modes": [m.value for m in enabled_modes(s)],
            "default_mode": default_mode(s).value,
            "k": s.retrieval_k,
            "fusion_weight": s.fusion_weight,
            "prices": {  # flat fields: the chat and judge models' registry prices (kept for older clients)
                "chat_in": chat_in, "chat_out": chat_out, "judge_in": judge_in, "judge_out": judge_out,
                "unit": "usd_per_1m_tokens", "chat_model": s.chat_model, "judge_model": s.llm_eval_judge_model,
                "models": models,
            },
            "models": models,  # the registry: [{id, label, price_in, price_out}]
            "eval_defaults": {  # what a new evaluation run starts with (the run picks its own models)
                part: {"model": getattr(s, f"llm_eval_{part}_model"), "backup": getattr(s, f"llm_eval_{part}_backup"),
                       "effort": getattr(s, f"llm_eval_{part}_effort")} for part in ("answer", "judge")},
        }

    @app.post("/retrieval/search", response_model=SearchReport)
    def retrieval_search(body: SearchRequest, request: Request):
        return search(body.query, body.modes, body.k, body.filters, stores=request.app.state.stores, profile_id=body.profile_id)

    @app.post("/chat")
    def chat_stream(body: ChatRequest, request: Request):
        """Server-Sent Events: one contract event as JSON per `data:` line, ending with `done`."""
        kwargs = dict(request.app.state.chat_kwargs)
        events = bind_iter(_sse(body, kwargs), body.session_id, "Search", "user")  # log lines carry the run
        return StreamingResponse(
            events, media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"})

    @app.get("/ingest/runs")
    def ingest_runs(request: Request):
        return request.app.state.records.query("ingest_runs", order_by="started_at DESC")

    @app.get("/ingest/feeds")
    def ingest_feeds(
        request: Request,
        limit: int = Query(20, ge=1, le=200),
        offset: int = Query(0, ge=0),
        files_limit: int = Query(50, ge=1, le=1000),
    ):
        return list_feeds(request.app.state.records, limit, offset, files_limit)

    @app.get("/ingest/failed")
    def ingest_failed(request: Request):
        settings = get_settings()
        records = request.app.state.records
        errors = records.query("ingest_errors", order_by="at DESC")
        flags = records.query("ingest_flags", order_by="at DESC")
        for f in flags:  # flags are stored without a folder; it follows the quarantine layout
            rel = f"{settings.failed_dir.name}/{f['run_id']}/{safe_name(f['file'])}"
            f["failed_dir"] = rel if (settings.failed_dir / f["run_id"] / safe_name(f["file"])).is_dir() else None
        for e in errors:
            e["failed_dir"] = e.get("failed_dir") or None
        names = run_index()
        for item in (*errors, *flags):
            item["files"] = _files_in(settings.data_dir, settings.failed_dir, item["failed_dir"])
            item.update(names.get(item["run_id"], {"run_name": "", "source": ""}))  # the run's label, from the logs
        return {"errors": errors, "flags": flags}

    @app.get("/ingest/failed/file")
    def ingest_failed_file(path: str = Query(min_length=1, max_length=500)):
        return _serve_under(get_settings().failed_dir, path)

    @app.get("/ingest/raw/file")
    def ingest_raw_file(path: str = Query(min_length=1, max_length=500)):
        return _serve_under(get_settings().raw_dir, path)

    @app.get("/eval/testset")
    def eval_testset():
        return [i.model_dump() for i in load_testset()]

    @app.put("/eval/testset")
    def eval_testset_put(items: list[TestItem]):
        return [i.model_dump() for i in save_testset(items)]

    @app.post("/eval/runs")
    def eval_run_start(body: RunRequest, request: Request):
        cfg = EvalConfig(**body.model_dump(exclude={"label", "max_cost_usd"}))
        run_id = start_run(cfg, body.label, stores=request.app.state.stores, store=request.app.state.eval_runs,
                           max_cost_usd=body.max_cost_usd)
        return {"run_id": run_id}

    @app.get("/eval/runs")
    def eval_runs(request: Request):
        return request.app.state.eval_runs.list()

    @app.get("/eval/runs/{run_id}")
    def eval_run(run_id: str, request: Request):
        run = request.app.state.eval_runs.get(run_id)
        if not run:
            raise HTTPException(404, "Run not found")
        return run

    @app.delete("/eval/runs/{run_id}")
    def eval_run_delete(run_id: str, request: Request):
        if not request.app.state.eval_runs.delete(run_id):
            raise HTTPException(404, "Run not found")
        return {"deleted": run_id}

    @app.get("/eval/compare")
    def eval_compare(request: Request, a: str = Query(min_length=1), b: str = Query(min_length=1)):
        store = request.app.state.eval_runs
        ra, rb = store.get(a), store.get(b)
        if not ra or not rb:
            raise HTTPException(404, "Run not found")
        return compare(ra, rb)

    @app.post("/eval/compare-many")
    def eval_compare_many(body: CompareManyRequest, request: Request):
        try:
            runs = load_for_compare(body.run_ids, request.app.state.eval_runs.get)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        return compare_many(runs)

    app.include_router(vectors_router)
    app.include_router(logs_router)
    app.include_router(ingest_live_router)
    app.include_router(mockgen_router)
    app.include_router(profiles_router)
    app.include_router(analytics_router)
    app.include_router(assistant_router)
    app.include_router(feedback_router)
    return app


def _sse(body: ChatRequest, kwargs: dict[str, Any]):
    """Events of one answer as SSE lines; one `api.log` line per request (never the question text)."""
    t0, count, last = time.perf_counter(), 0, "none"
    try:
        for event in chat(body.session_id, body.message, body.focus_id, profile_id=body.profile_id, **kwargs):
            count += 1
            last = event.type if event.type != "error" else f"error:{event.data.code}"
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


def _files_in(data_dir: Path, failed_dir: Path, rel: str | None) -> list[str]:
    """Files inside a quarantine folder, as paths relative to the data dir (usable with /ingest/failed/file)."""
    if not rel:
        return []
    folder = (data_dir / rel).resolve()
    if not folder.is_relative_to(failed_dir.resolve()) or not folder.is_dir():
        return []
    base = data_dir.resolve()
    return sorted(p.relative_to(base).as_posix() for p in folder.iterdir() if p.is_file())


app = create_app()
