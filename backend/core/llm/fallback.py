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
The model that actually answered is noted in the turn's recorder (`use_recorder`), read for the turn line and `done`,
together with the call's tokens under that model (`record_tokens`): every paid call of a turn is counted once, here.
The policy itself (errors, recorder, cooldown, `FallbackRun`) is in `policy.py`; this module only makes the calls.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from typing import Any

from langchain.agents.middleware import ModelFallbackMiddleware
from langchain_core.callbacks import (
    AsyncCallbackManagerForLLMRun,
    CallbackManagerForLLMRun,
)
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import BaseMessage
from langchain_core.outputs import ChatGenerationChunk, ChatResult
from langgraph.errors import GraphBubbleUp

from core.llm.policy import (
    STICKY,
    FallbackRun,
    _Pair,
    messages_usage,
    record_tokens,
    record_used,
)

# ---- adapters: only the calling ---------------------------------------------------------------------------------

def _attempt(p: _Pair, call_main: Callable[[], Any], call_backup: Callable[[], Any]) -> tuple[Any, str]:
    """(result, id of the model that produced it); the order and the failure rules are `FallbackRun`'s."""
    run = FallbackRun(p)
    calls = {"main": call_main, "backup": call_backup}
    for step in (0, 1):
        try:
            out = calls[run.order[step]]()
        except GraphBubbleUp:
            raise
        except Exception as exc:  # noqa: BLE001  the policy decides what is retryable
            run.failed(step, exc)
        else:
            return out, run.succeeded(step)
    raise AssertionError("unreachable")  # pragma: no cover


async def _aattempt(p: _Pair, call_main: Callable[[], Awaitable[Any]],
                    call_backup: Callable[[], Awaitable[Any]]) -> tuple[Any, str]:
    """`_attempt` for coroutines (the lock is never held across an await)."""
    run = FallbackRun(p)
    calls = {"main": call_main, "backup": call_backup}
    for step in (0, 1):
        try:
            out = await calls[run.order[step]]()
        except GraphBubbleUp:
            raise
        except Exception as exc:  # noqa: BLE001  the policy decides what is retryable
            run.failed(step, exc)
        else:
            return out, run.succeeded(step)
    raise AssertionError("unreachable")  # pragma: no cover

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
        record_tokens(self.use, used, messages_usage([g.message for g in out.generations]))
        return out

    async def _agenerate(self, messages: list[BaseMessage], stop: list[str] | None = None,
                         run_manager: AsyncCallbackManagerForLLMRun | None = None, **kwargs: Any) -> ChatResult:
        kwargs = self._kw(kwargs)
        out, used = await _aattempt(
            self._pair(),
            lambda: self.main._agenerate(messages, stop=stop, run_manager=run_manager, **kwargs),
            lambda: self.backup._agenerate(messages, stop=stop, run_manager=run_manager, **kwargs))  # type: ignore[union-attr]
        record_used(self.use, used)
        record_tokens(self.use, used, messages_usage([g.message for g in out.generations]))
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
        chunks = [first.message]
        try:
            yield first
            for chunk in it:
                chunks.append(chunk.message)
                yield chunk
        finally:  # a stream stopped early still spent what it streamed
            record_tokens(self.use, used, messages_usage(chunks))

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
        chunks = [first.message]
        try:
            yield first
            async for chunk in it:
                chunks.append(chunk.message)
                yield chunk
        finally:
            record_tokens(self.use, used, messages_usage(chunks))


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
        record_tokens(self.use, used, messages_usage(getattr(out, "result", out)))
        return out

    async def awrap_model_call(self, request: Any, handler: Callable[[Any], Any]) -> Any:
        async def main() -> Any:
            return await handler(request)

        async def backup() -> Any:
            return await handler(_for_backup(request, self.models[0]))

        out, used = await _aattempt(self._pair(request), main, backup)
        record_used(self.use, used, agent=True)
        record_tokens(self.use, used, messages_usage(getattr(out, "result", out)))
        return out
