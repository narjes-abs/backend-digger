"""Provider fallback: when the main model's provider fails (5xx, timeout, 429, connection error) the call is sent to
the use's backup model once. Validation errors (other 4xx) and bad content never fall back.

- `FallbackChatModel`: a chat model over (main, backup) for direct calls (query translation, follow-ups, CRAG retry,
  fallback answer, evaluation answer and judge, assistant). Structured output goes through tool calling (the base
  `with_structured_output`), the mechanism verified on every registry model.
- `ProviderFallbackMiddleware`: the same rule for a `create_agent` agent (LangChain's `ModelFallbackMiddleware`,
  narrowed to provider errors, with logging); the request is re-sent with `model=backup`, so tools and the
  structured-answer tool are bound to the backup as well.

Each fallback logs `model_fallback use=.. main=.. backup=.. reason=..` (WARN). Both failing raises `ModelUnavailable`.

Sticky backup (`StickyBackup`, process-wide per (use, main id)): a provider failure of the main opens a cooldown of
`llm_backup_cooldown_s` (read per request; 0 = off). Until it ends, calls of that use go to the backup first (the main
is not tried); a provider failure of the backup then tries the main once. After the cooldown the main is tried again:
success closes it (INFO `model_sticky_end`), failure re-opens it. Opening logs WARN `model_sticky .. until=<ISO>`.
The model that actually answered is noted in the turn's recorder (`use_recorder`), read for the turn line and `done`.
"""

from __future__ import annotations

import threading
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx
from langchain.agents.middleware import ModelFallbackMiddleware
from langchain_core.callbacks import (
    AsyncCallbackManagerForLLMRun,
    CallbackManagerForLLMRun,
)
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import BaseMessage
from langchain_core.outputs import ChatGenerationChunk, ChatResult
from langgraph.errors import GraphBubbleUp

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
    `agent` (last agent model call) and `fallbacks` [(use, main, backup)]. Mutating one shared dict works across the
    copied contexts LangGraph and worker threads run in."""
    rec = recorder if recorder is not None else new_recorder()
    token = _recorder.set(rec)
    try:
        yield rec
    finally:
        _recorder.reset(token)


def new_recorder() -> dict[str, Any]:
    return {"calls": [], "agent": None, "fallbacks": []}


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


def _attempt(p: _Pair, call_main: Callable[[], Any], call_backup: Callable[[], Any]) -> tuple[Any, str]:
    """(result, id of the model that produced it). Normal: the main, on a provider error the backup once. During a
    cooldown: the backup, on a provider error the main once. Both failing raises `ModelUnavailable`."""
    if p.has_backup and STICKY.active(p.use, p.main_id):
        try:
            return call_backup(), p.backup_id
        except GraphBubbleUp:
            raise
        except Exception as exc:
            if not is_provider_error(exc):
                raise
            _backup_failed_first(p.use, p.main_id, p.backup_id, exc, p.area)
        try:
            out = call_main()
        except GraphBubbleUp:
            raise
        except Exception as exc:
            if is_provider_error(exc):
                STICKY.open(p.use, p.main_id, p.backup_id, p.area)
                raise ModelUnavailable(p.use, p.main_id, p.backup_id, exc) from exc
            raise
        STICKY.close(p.use, p.main_id, p.area)
        return out, p.main_id
    try:
        out = call_main()
    except GraphBubbleUp:
        raise
    except Exception as exc:
        if not p.has_backup or not is_provider_error(exc):
            raise
        note_fallback(p.use, p.main_id, p.backup_id, exc, p.area, **_extra(p.use))
        STICKY.open(p.use, p.main_id, p.backup_id, p.area)
    else:
        if p.has_backup:
            STICKY.close(p.use, p.main_id, p.area)
        return out, p.main_id
    try:
        out = call_backup()
    except GraphBubbleUp:
        raise
    except Exception as exc:
        if is_provider_error(exc):
            raise ModelUnavailable(p.use, p.main_id, p.backup_id, exc) from exc
        raise
    return out, p.backup_id


async def _aattempt(p: _Pair, call_main: Callable[[], Awaitable[Any]],
                    call_backup: Callable[[], Awaitable[Any]]) -> tuple[Any, str]:
    """`_attempt` for coroutines (the lock is never held across an await)."""
    if p.has_backup and STICKY.active(p.use, p.main_id):
        try:
            return await call_backup(), p.backup_id
        except GraphBubbleUp:
            raise
        except Exception as exc:
            if not is_provider_error(exc):
                raise
            _backup_failed_first(p.use, p.main_id, p.backup_id, exc, p.area)
        try:
            out = await call_main()
        except GraphBubbleUp:
            raise
        except Exception as exc:
            if is_provider_error(exc):
                STICKY.open(p.use, p.main_id, p.backup_id, p.area)
                raise ModelUnavailable(p.use, p.main_id, p.backup_id, exc) from exc
            raise
        STICKY.close(p.use, p.main_id, p.area)
        return out, p.main_id
    try:
        out = await call_main()
    except GraphBubbleUp:
        raise
    except Exception as exc:
        if not p.has_backup or not is_provider_error(exc):
            raise
        note_fallback(p.use, p.main_id, p.backup_id, exc, p.area, **_extra(p.use))
        STICKY.open(p.use, p.main_id, p.backup_id, p.area)
    else:
        if p.has_backup:
            STICKY.close(p.use, p.main_id, p.area)
        return out, p.main_id
    try:
        out = await call_backup()
    except GraphBubbleUp:
        raise
    except Exception as exc:
        if is_provider_error(exc):
            raise ModelUnavailable(p.use, p.main_id, p.backup_id, exc) from exc
        raise
    return out, p.backup_id


# ---- direct calls -------------------------------------------------------------------------------------------------

_DONE = object()  # a stream that ended before its first chunk


class FallbackChatModel(BaseChatModel):
    """`main`, and on a provider error `backup` (once); during a sticky cooldown the backup first, then the main once.
    Tools are bound through `main.bind_tools` (both models speak the same OpenAI-compatible API) and sent to
    whichever model runs."""

    main: BaseChatModel
    backup: BaseChatModel | None = None
    use: str = "chat"
    main_id: str = ""
    backup_id: str = ""
    area: str = "agent"
    temperature: float | None = None  # sent with each request when set (RAGAs sets it on the judge before scoring)

    @property
    def _llm_type(self) -> str:
        return "fallback-chat"

    def _kw(self, kwargs: dict[str, Any]) -> dict[str, Any]:
        if self.temperature is not None:
            kwargs.setdefault("temperature", self.temperature)
        return kwargs

    @property
    def _identifying_params(self) -> dict[str, Any]:
        return {"use": self.use, "main": self.main_id, "backup": self.backup_id}

    def bind_tools(self, tools: Any, **kwargs: Any) -> Any:
        bound = self.main.bind_tools(tools, **kwargs)
        return self.bind(**getattr(bound, "kwargs", {}))

    def map_models(self, fn: Callable[[BaseChatModel], BaseChatModel]) -> FallbackChatModel:
        """A copy with `fn` applied to the main and the backup model (e.g. another effort or timeout)."""
        return self.model_copy(update={"main": fn(self.main), "backup": fn(self.backup) if self.backup is not None else None})

    def sticky_active(self) -> bool:
        """True while calls go to the backup first (see `StickyBackup`)."""
        return self.backup is not None and STICKY.active(self.use, self.main_id)

    def _pair(self) -> _Pair:
        return _Pair(self.use, self.main_id, self.backup_id, self.area, self.backup is not None)

    def _generate(self, messages: list[BaseMessage], stop: list[str] | None = None,
                  run_manager: CallbackManagerForLLMRun | None = None, **kwargs: Any) -> ChatResult:
        kwargs = self._kw(kwargs)
        out, used = _attempt(
            self._pair(),
            lambda: self.main._generate(messages, stop=stop, run_manager=run_manager, **kwargs),
            lambda: self.backup._generate(messages, stop=stop, run_manager=run_manager, **kwargs))  # type: ignore[union-attr]
        record_used(self.use, used)
        return out

    async def _agenerate(self, messages: list[BaseMessage], stop: list[str] | None = None,
                         run_manager: AsyncCallbackManagerForLLMRun | None = None, **kwargs: Any) -> ChatResult:
        kwargs = self._kw(kwargs)
        out, used = await _aattempt(
            self._pair(),
            lambda: self.main._agenerate(messages, stop=stop, run_manager=run_manager, **kwargs),
            lambda: self.backup._agenerate(messages, stop=stop, run_manager=run_manager, **kwargs))  # type: ignore[union-attr]
        record_used(self.use, used)
        return out

    def _stream(self, messages: list[BaseMessage], stop: list[str] | None = None,
                run_manager: CallbackManagerForLLMRun | None = None, **kwargs: Any) -> Iterator[ChatGenerationChunk]:
        """Switches model only before the first chunk; a failure mid-stream is raised (text was already sent)."""
        kwargs = self._kw(kwargs)

        def start(model: BaseChatModel) -> Callable[[], tuple[Any, Iterator[ChatGenerationChunk]]]:
            def go() -> tuple[Any, Iterator[ChatGenerationChunk]]:
                it = model._stream(messages, stop=stop, run_manager=run_manager, **kwargs)
                try:
                    return next(it), it
                except StopIteration:
                    return _DONE, it
            return go

        (first, it), used = _attempt(self._pair(), start(self.main), start(self.backup))  # type: ignore[arg-type]
        record_used(self.use, used)
        if first is _DONE:
            return
        yield first
        yield from it

    async def _astream(self, messages: list[BaseMessage], stop: list[str] | None = None,
                       run_manager: AsyncCallbackManagerForLLMRun | None = None,
                       **kwargs: Any) -> AsyncIterator[ChatGenerationChunk]:
        kwargs = self._kw(kwargs)

        def start(model: BaseChatModel) -> Callable[[], Awaitable[tuple[Any, AsyncIterator[ChatGenerationChunk]]]]:
            async def go() -> tuple[Any, AsyncIterator[ChatGenerationChunk]]:
                it = model._astream(messages, stop=stop, run_manager=run_manager, **kwargs)
                try:
                    return await it.__anext__(), it
                except StopAsyncIteration:
                    return _DONE, it
            return go

        (first, it), used = await _aattempt(self._pair(), start(self.main), start(self.backup))  # type: ignore[arg-type]
        record_used(self.use, used)
        if first is _DONE:
            return
        yield first
        async for chunk in it:
            yield chunk


# ---- the agent ----------------------------------------------------------------------------------------------------

def _model_id(model: Any) -> str:
    return str(getattr(model, "model_name", None) or getattr(model, "model", None) or "")


def _for_backup(request: Any, backup: BaseChatModel) -> Any:
    """The request re-sent to the backup, without provider-specific cache settings the backup cannot accept
    (LangChain's own sanitizer; skipped when this LangChain version does not have it)."""
    try:
        from langchain.agents.middleware.model_fallback import (
            _sanitize_request_for_fallback,
        )
    except ImportError:  # pragma: no cover
        return request.override(model=backup)
    return _sanitize_request_for_fallback(request, backup).override(model=backup)


class ProviderFallbackMiddleware(ModelFallbackMiddleware):
    """`ModelFallbackMiddleware` that falls back only on provider errors, logs `model_fallback`, notes the model that
    answered, raises `ModelUnavailable` when the backup fails too, and sends calls to the backup first during a sticky
    cooldown (`StickyBackup`)."""

    def __init__(self, backup: BaseChatModel | None, *, use: str = "chat", main_id: str = "", backup_id: str = "",
                 area: str = "agent") -> None:
        """`backup=None`: no fallback, the middleware only notes which model answered."""
        if backup is not None:
            super().__init__(backup)
        else:
            super(ModelFallbackMiddleware, self).__init__()
            self.models = []
        self.use, self.main_id, self.area = use, main_id, area
        self.backup_id = (backup_id or _model_id(backup)) if backup is not None else ""

    def _main_id(self, request: Any) -> str:
        return self.main_id or _model_id(getattr(request, "model", None))

    def _pair(self, request: Any) -> _Pair:
        return _Pair(self.use, self._main_id(request), self.backup_id, self.area, bool(self.models))

    def wrap_model_call(self, request: Any, handler: Callable[[Any], Any]) -> Any:
        out, used = _attempt(self._pair(request), lambda: handler(request),
                             lambda: handler(_for_backup(request, self.models[0])))
        record_used(self.use, used, agent=True)
        return out

    async def awrap_model_call(self, request: Any, handler: Callable[[Any], Any]) -> Any:
        async def main() -> Any:
            return await handler(request)

        async def backup() -> Any:
            return await handler(_for_backup(request, self.models[0]))

        out, used = await _aattempt(self._pair(request), main, backup)
        record_used(self.use, used, agent=True)
        return out
