"""POST /feedback: thumbs up / down (and an optional comment) on one chat answer (docs/contract.md).
GET /feedback: the ratings, newest first, with what they rated (developer console)."""

from typing import Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field

from api.auth import require_developer, require_user
from core.analytics.answers import feedback_list
from core.logs import get_logger, log_event
from core.storage.feedback_store import FeedbackStore

router = APIRouter(tags=["feedback"])


class FeedbackRequest(BaseModel):
    session_id: str = Field(min_length=1, max_length=200)
    message_id: str = Field(min_length=1, max_length=200)
    rating: Literal["up", "down"]
    comment: str | None = Field(default=None, max_length=2000)


def _store(request: Request) -> FeedbackStore:
    return getattr(request.app.state, "feedback", None) or FeedbackStore()


@router.get("/feedback", dependencies=[Depends(require_developer)])
def get_feedback(request: Request, rating: Literal["up", "down"] | None = None,
                 limit: int = Query(50, ge=1, le=500)) -> dict[str, list]:
    return {"rows": feedback_list(_store(request), rating, limit)}


@router.post("/feedback", dependencies=[Depends(require_user)])
def post_feedback(body: FeedbackRequest, request: Request) -> dict[str, bool]:
    _store(request).add_feedback(body.message_id, body.session_id, body.rating, (body.comment or "").strip() or None)
    log_event(get_logger("api"), "INFO", "POST /feedback", session=body.session_id, rating=body.rating,
              comment=bool(body.comment))
    return {"ok": True}
