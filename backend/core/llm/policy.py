"""Fallback policy, kept apart from any model call: what counts as a provider failure, which model to try next (the
main, then the backup once; during a sticky cooldown the backup first, then the main once), what to record (the
turn's recorder, `model_fallback` / `model_sticky` logs) and the process-wide cooldown (`StickyBackup`).
`FallbackRun` is the state machine; the sync, async and stream adapters in `fallback.py` only make the calls.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx

from core.logs import get_logger, log_event

PROVIDER_STATUS = (408, 429)  # plus every 5xx

_recorder: ContextVar[dict[str, Any] | None] = ContextVar("model_recorder", default=None)


class ModelUnavailable(Exception):
    """The main model and its backup both failed with a provider error."""

    def __init__(self, use: str, main: str, backup: str, cause: BaseException) -> None:
        super().__init__(f"{use}: {main} and backup {backup} failed ({reason_of(cause)})")
        self.use, self.main, self.backup, self.cause = use, main, backup, cause


def _status(exc: BaseException) -> int | None:
    code = getattr(exc, "status_code", None)
    if code is None:
        code = getattr(getattr(exc, "response", None), "status_code", None)
    return code if isinstance(code, int) else None


def is_provider_error(exc: BaseException) -> bool:
    """A failure of the provider, not of the request: 5xx, 408 / 429, timeouts and connection errors."""
    if isinstance(exc, ModelUnavailable):
        return False
    names = {c.__name__ for c in type(exc).__mro__}
    if names & {"APIConnectionError", "APITimeoutError", "RateLimitError", "InternalServerError"}:
        return True
    if isinstance(exc, (httpx.TransportError, httpx.TimeoutException, TimeoutError, ConnectionError)):
        return True
    code = _status(exc)
    return code is not None and (code >= 500 or code in PROVIDER_STATUS)


def reason_of(exc: BaseException) -> str:
    """Short reason for the log: the HTTP status, else the error kind."""
    code = _status(exc)
    if code is not None:
        return str(code)
    names = {c.__name__ for c in type(exc).__mro__}
    if "APITimeoutError" in names or isinstance(exc, (httpx.TimeoutException, TimeoutError)):
        return "timeout"
    if "APIConnectionError" in names or isinstance(exc, (httpx.TransportError, ConnectionError)):
        return "connection"
    return type(exc).__name__


# ---- which model answered (per turn) ----------------------------------------------------------------------------

@contextmanager
def use_recorder(recorder: dict[str, Any] | None = None) -> Iterator[dict[str, Any]]:
    """Within the block, model calls note the model that answered in the (mutable) recorder: `calls` [(use, id)],
    `agent` (last agent model call), `fallbacks` [(use, main, backup)] and `tokens` {(use, id): [in, out]}, every paid
    call's usage by the model that answered it (`record_tokens`). Mutating one shared dict works across the copied
    contexts LangGraph and worker threads run in."""
    rec = recorder if recorder is not None else new_recorder()
    token = _recorder.set(rec)
    try:
        yield rec
    finally:
        _recorder.reset(token)


def new_recorder() -> dict[str, Any]:
    return {"calls": [], "agent": None, "fallbacks": [], "tokens": {}}


_tokens_lock = threading.Lock()  # an abandoned answer-check retry adds its tokens from a worker thread


def record_tokens(use: str, model_id: str, usage: Any) -> None:
    """Add one call's token usage (`usage_metadata`, or the summed usage of its messages) to the recorder's `tokens`
    under (use, the model that answered; "" when not known)."""
    rec = _recorder.get()
    if rec is None or not usage:
        return
    tin, tout = int(usage.get("input_tokens", 0) or 0), int(usage.get("output_tokens", 0) or 0)
    if not (tin or tout):
        return
    with _tokens_lock:
        cell = rec.setdefault("tokens", {}).setdefault((use, model_id or ""), [0, 0])
        cell[0] += tin
        cell[1] += tout


def tokens_of(recorder: dict[str, Any]) -> list[tuple[str, str, int, int]]:
    """The recorder's token usage as [(use, model id, input, output)] in the order first seen (a stable snapshot)."""
    with _tokens_lock:
        return [(use, model, cell[0], cell[1]) for (use, model), cell in recorder.get("tokens", {}).items()]


def messages_usage(messages: Any) -> dict[str, int]:
    """The summed `usage_metadata` of a call's messages (an AIMessage, a list of them, or a ChatResult's)."""
    total = {"input_tokens": 0, "output_tokens": 0}
    for m in messages if isinstance(messages, list | tuple) else [messages]:
        usage = getattr(m, "usage_metadata", None) or {}
        total["input_tokens"] += int(usage.get("input_tokens", 0) or 0)
        total["output_tokens"] += int(usage.get("output_tokens", 0) or 0)
    return total


def current_recorder() -> dict[str, Any] | None:
    return _recorder.get()


def record_used(use: str, model_id: str, agent: bool = False) -> None:
    rec = _recorder.get()
    if rec is None or not model_id:
        return
    rec["calls"].append((use, model_id))
    if agent:
        rec["agent"] = model_id


def note_fallback(use: str, main: str, backup: str, exc: BaseException, area: str = "agent", **extra: Any) -> None:
    rec = _recorder.get()
    if rec is not None:
        rec["fallbacks"].append((use, main, backup))
    log_event(get_logger(area), "WARN", "model_fallback", use=use, main=main, backup=backup, reason=reason_of(exc), **extra)


def _extra(use: str) -> dict[str, Any]:
    return {"assistant": True} if use == "assistant" else {}


# ---- sticky backup -------------------------------------------------------------------------------------------------

DEFAULT_COOLDOWN_S = 60.0


def backup_cooldown_s() -> float:
    """`llm_backup_cooldown_s` of the request being answered: the chat turn's settings, else the profile in use
    (`use_profile`, else the active one), else the env. Read only when a cooldown is open or about to open."""
    settings: Any = None
    try:
        from core.agent.agent import current_turn_settings

        settings = current_turn_settings()
    except Exception:  # noqa: BLE001
        settings = None
    if settings is None:
        try:
            from core.profiles import resolve_settings

            settings = resolve_settings()
        except Exception:  # noqa: BLE001  no readable profile: the env value
            from core.config import get_settings

            settings = get_settings()
    try:
        return max(0.0, float(getattr(settings, "llm_backup_cooldown_s", DEFAULT_COOLDOWN_S)))
    except (TypeError, ValueError):
        return DEFAULT_COOLDOWN_S


class StickyBackup:
    """Process-wide cooldowns per (use, main model id): after a provider failure of the main, calls of that use go to
    the backup first until the cooldown (`backup_cooldown_s`, read per request) ends. A later success of the main
    closes it. `clock` (wall time, seconds) is replaceable for tests."""

    def __init__(self, clock: Callable[[], float] = time.time) -> None:
        self.clock = clock
        self._lock = threading.Lock()
        self._opened: dict[tuple[str, str], float] = {}
        self._expired: set[tuple[str, str]] = set()  # cooldown ran out, no main success yet (for the end log)

    def active(self, use: str, main_id: str) -> bool:
        with self._lock:
            opened = self._opened.get((use, main_id))
        if opened is None:
            return False
        if self.clock() < opened + backup_cooldown_s():
            return True
        with self._lock:  # expired: stop re-resolving settings; remember it so close() still logs the real end
            if self._opened.get((use, main_id)) == opened:
                del self._opened[(use, main_id)]
                self._expired.add((use, main_id))
        return False

    def open(self, use: str, main_id: str, backup_id: str, area: str = "agent") -> None:
        """The main failed: (re)open the cooldown. Logged only when it was not open already. 0 s = never opens."""
        cooldown = backup_cooldown_s()
        if cooldown <= 0:
            return
        now = self.clock()
        with self._lock:
            prev = self._opened.get((use, main_id))
            self._opened[(use, main_id)] = now
            self._expired.discard((use, main_id))
        if prev is None or now >= prev + cooldown:
            until = datetime.fromtimestamp(now + cooldown, tz=UTC).isoformat(timespec="seconds")
            log_event(get_logger(area), "WARN", "model_sticky", use=use, main=main_id, backup=backup_id, until=until)

    def close(self, use: str, main_id: str, area: str = "agent") -> None:
        """The main answered: end the cooldown (logged when one was open)."""
        with self._lock:
            had = self._opened.pop((use, main_id), None)
            was_expired = (use, main_id) in self._expired
            self._expired.discard((use, main_id))
        if had is not None or was_expired:
            log_event(get_logger(area), "INFO", "model_sticky_end", use=use, main=main_id)

    def reset(self) -> None:
        with self._lock:
            self._opened.clear()
            self._expired.clear()


STICKY = StickyBackup()


def reset_sticky() -> None:
    """Forget every open cooldown (tests, or after a settings change that should retry the mains at once)."""
    STICKY.reset()


def _backup_failed_first(use: str, main_id: str, backup_id: str, exc: BaseException, area: str) -> None:
    """During a cooldown the backup (tried first) failed with a provider error and the main is tried: noted like a
    fallback (from the backup to the main), so a stream that already showed backup text is reset."""
    rec = _recorder.get()
    if rec is not None:
        rec["fallbacks"].append((use, backup_id, main_id))
    log_event(get_logger(area), "WARN", "model_fallback", use=use, main=backup_id, backup=main_id,
              reason=reason_of(exc), sticky=True, **_extra(use))


@dataclass
class _Pair:
    """Which use / models a call is for, and whether there is a backup at all."""

    use: str
    main_id: str
    backup_id: str
    area: str
    has_backup: bool


class FallbackRun:
    """One call's decisions. `order` is the two steps: main then backup, or backup then main during a cooldown. The
    adapter calls `order[0]`; on an exception it asks `failed(0, exc)` (re-raises, or returns to go on with step 1),
    then `order[1]` with `failed(1, exc)` (always raises); on success `succeeded(step)` gives the answering model id."""

    def __init__(self, pair: _Pair) -> None:
        self.p = pair
        self.sticky = pair.has_backup and STICKY.active(pair.use, pair.main_id)
        self.order = ("backup", "main") if self.sticky else ("main", "backup")

    def succeeded(self, step: int) -> str:
        p, role = self.p, self.order[step]
        if role == "main" and p.has_backup:
            STICKY.close(p.use, p.main_id, p.area)
        return p.main_id if role == "main" else p.backup_id

    def failed(self, step: int, exc: Exception) -> None:
        p = self.p
        if step == 1:
            if not is_provider_error(exc):
                raise exc
            if self.sticky:  # the main was the retry
                STICKY.open(p.use, p.main_id, p.backup_id, p.area)
            raise ModelUnavailable(p.use, p.main_id, p.backup_id, exc) from exc
        if not is_provider_error(exc) or not p.has_backup:
            raise exc
        if self.sticky:
            _backup_failed_first(p.use, p.main_id, p.backup_id, exc, p.area)
        else:
            note_fallback(p.use, p.main_id, p.backup_id, exc, p.area, **_extra(p.use))
            STICKY.open(p.use, p.main_id, p.backup_id, p.area)
