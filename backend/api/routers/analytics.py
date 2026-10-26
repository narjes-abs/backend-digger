"""Analytics API: Overview numbers and the Reports tabs (usage, freshness, errors, gaps, answers). Logic: core/analytics."""

from fastapi import APIRouter, HTTPException, Query, Request

from core.analytics.overview import TABS, build_overview, build_report
from core.config import get_settings
from core.llm.registry import price

router = APIRouter(prefix="/analytics", tags=["analytics"])


def _kwargs() -> dict:
    """Turns are priced by the model on their log line (registry); lines without one at the active chat model's price."""
    s = get_settings()
    try:
        from core.profiles import resolve_settings

        chat_model = resolve_settings().chat_model
    except Exception:  # noqa: BLE001  no readable profile: the env chat model
        chat_model = s.chat_model
    price_in, price_out = price(chat_model, s.chat_model)
    return {"price_in": price_in, "price_out": price_out, "stale_days": s.stale_days}


def _active(request: Request) -> set[str]:
    live = getattr(request.app.state, "live_runs", None)  # created on the first upload; none yet means nothing is indexing
    return live.active_files() if live is not None else set()


@router.get("/overview")
def overview(request: Request):
    return build_overview(request.app.state.records, request.app.state.eval_runs, active_files=_active(request),
                          feedback=request.app.state.feedback, **_kwargs())


@router.get("/reports/{tab}")
def report(request: Request, tab: str, range: str = Query("7d", pattern="^(24h|7d|30d)$")):
    if tab not in TABS:
        raise HTTPException(404, f"Unknown report. Choose one of {', '.join(TABS)}.")
    return build_report(tab, range, request.app.state.records, request.app.state.eval_runs, active_files=_active(request),
                        feedback=request.app.state.feedback, **_kwargs())
