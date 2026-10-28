"""Developer assistant API: SSE chat, re-index, index status. Logic lives in core/assistant/."""

import time
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

from core.assistant import assistant as A
from core.assistant.project_index import default_manifest_path, index_status
from core.logs import get_logger, log_event
from core.logs.run_context import bind_iter

router = APIRouter(prefix="/assistant", tags=["assistant"])


def _sse(body: A.AssistantRequest, kwargs: dict[str, Any]):
    """Events of one answer as SSE lines; one `api.log` line per request (never the question text)."""
    t0, count, last = time.perf_counter(), 0, "none"
    try:
        for event in A.chat(body.session_id, body.message, body.page, voice=body.voice, **kwargs):
            count += 1
            last = event.type if event.type != "error" else f"error:{event.data.code}"
            yield f"data: {event.model_dump_json(exclude_none=True)}\n\n"
    finally:
        log_event(get_logger("api"), "INFO", "POST /assistant/chat", session=body.session_id,
                  page=(body.page.module if body.page else None) or "-",
                  ms=round((time.perf_counter() - t0) * 1000), events=count, last=last)


@router.post("/chat")
def assistant_chat(body: A.AssistantRequest, request: Request):
    kwargs = dict(getattr(request.app.state, "assistant_kwargs", {}))
    events = bind_iter(_sse(body, kwargs), body.session_id, "Assistant", "console")
    return StreamingResponse(events, media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"})


@router.post("/reindex")
def assistant_reindex(request: Request):
    """Index new and changed project files (incremental). Needs the embedding key; counts come back."""
    index = getattr(request.app.state, "assistant_index", None) or A.default_index()
    try:
        return index.reindex()
    except Exception as exc:  # noqa: BLE001  a readable message instead of a 500
        log_event(get_logger("agent"), "ERROR", "assistant reindex failed", assistant=True, error=f"{type(exc).__name__}: {exc}")
        raise HTTPException(502, f"Re-index failed ({type(exc).__name__}). Check the embedding settings and try again.") from None


@router.get("/status")
def assistant_status(request: Request):
    index = getattr(request.app.state, "assistant_index", None)
    return index.status() if index else index_status(default_manifest_path())


@router.delete("/sessions/{session_id}")
def assistant_clear(session_id: str, request: Request):
    """Drop the conversation memory of a session (the console's Clear button)."""
    A.clear_session(session_id, getattr(request.app.state, "assistant_checkpointer", None))
    return {"cleared": A.thread_id(session_id)}
