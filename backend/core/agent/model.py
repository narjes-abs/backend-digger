"""Chat models on OpenRouter (OpenAI-compatible): one model per LLM use (core/llm/registry.py) plus its backup,
optional IPv4-only transport, request timeout."""

from typing import Any

import httpx
from langchain_openai import ChatOpenAI

from core.config import Settings, get_settings
from core.llm.fallback import FallbackChatModel
from core.llm.registry import JEV, USE_BY_KEY, model_for, strip_jev


class ChatModelError(Exception):
    """The chat model cannot be built (missing key or model name)."""


def make_chat_model(settings: Settings | None = None, *, model: str | None = None, effort: str | None = None,
                    callbacks: list[Any] | None = None, timeout: float | None = None, max_retries: int = 1) -> ChatOpenAI:
    """One chat model: `model` (default: the user chat's `chat_model`) at `effort` (default: `agent_reasoning_effort`)."""
    settings = settings or get_settings()
    model = model if model is not None else settings.chat_model
    if model == JEV:
        raise ChatModelError("the model 'jev' must be resolved to a concrete model first (core/llm/jev.py)")
    model = strip_jev(model)  # "jev/<id>" is a stored pick: the concrete model runs
    effort = effort if effort is not None else settings.agent_reasoning_effort
    timeout = timeout if timeout is not None else settings.request_timeout
    if not settings.openrouter_api_key:
        raise ChatModelError("OPENROUTER_API_KEY is not set; add it to backend/.env")
    if not model:
        raise ChatModelError("CHAT_MODEL is not set; add it to backend/.env")
    extra: dict = {}
    if settings.force_ipv4:  # see core/config.py: some networks advertise IPv6 but cannot route it
        extra["http_client"] = httpx.Client(
            transport=httpx.HTTPTransport(local_address="0.0.0.0"), timeout=timeout)
        extra["http_async_client"] = httpx.AsyncClient(
            transport=httpx.AsyncHTTPTransport(local_address="0.0.0.0"), timeout=timeout)
    return ChatOpenAI(
        model=model,
        base_url=settings.openrouter_base_url,
        api_key=settings.openrouter_api_key,  # type: ignore[arg-type]  # plain str is accepted
        timeout=timeout,
        max_retries=max_retries,
        reasoning_effort=effort or None,
        stream_usage=True,  # custom base_url: ask for token usage in streams too
        callbacks=callbacks,
        **extra,
    )


MAIN_STALL_TIMEOUT_S = 15.0  # a main model with a backup gives up after this long without data (agent / assistant uses)


def make_use_pair(use: str, settings: Settings | None = None, *, timeout: float | None = None,
                  max_retries: int = 1, callbacks: list[Any] | None = None) -> tuple[ChatOpenAI, ChatOpenAI | None]:
    """(main, backup) chat models of an LLM use, at the use's reasoning effort. No backup when it equals the model.

    With a backup the main gets no client retries (the SDK would otherwise retry timeouts, connection errors, 408,
    429 with Retry-After and 5xx before the fallback sees an error) and, for the chat-side uses, a shorter stall
    timeout (`MAIN_STALL_TIMEOUT_S`, at most the request timeout); the backup keeps one retry and the full timeout.
    Without a backup the model keeps `max_retries` and `timeout`."""
    settings = settings or get_settings()
    model, backup, effort = model_for(settings, use)
    base = timeout if timeout is not None else settings.request_timeout
    if not backup or backup == model:
        return make_chat_model(settings, model=model, effort=effort, timeout=base, max_retries=max_retries,
                               callbacks=callbacks), None
    main_timeout = min(base, MAIN_STALL_TIMEOUT_S) if USE_BY_KEY[use].area == "agent" else base
    main = make_chat_model(settings, model=model, effort=effort, timeout=main_timeout, max_retries=0, callbacks=callbacks)
    alt = make_chat_model(settings, model=backup, effort=effort, timeout=base, max_retries=1, callbacks=callbacks)
    return main, alt


def make_use_model(use: str, settings: Settings | None = None, callbacks: list[Any] | None = None, *,
                   timeout: float | None = None, max_retries: int = 1) -> FallbackChatModel:
    """The chat model of an LLM use for direct calls: its model, and its backup when the provider fails (see
    `make_use_pair` for retries and timeouts). `callbacks` sit on the wrapper (the inner models are called below the
    callback layer)."""
    settings = settings or get_settings()
    model, backup, _effort = model_for(settings, use)
    main, alt = make_use_pair(use, settings, timeout=timeout, max_retries=max_retries)
    return FallbackChatModel(main=main, backup=alt, use=use, main_id=model, backup_id=backup if alt else "",
                             area=USE_BY_KEY[use].area, callbacks=callbacks)
