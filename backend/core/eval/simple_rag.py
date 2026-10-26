"""Simple RAG chain (course Part 3.5): retrieve -> prompt "answer only from the context, cite sources" -> chat model."""

import dataclasses
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

import httpx
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI

from core.config import Settings, get_settings
from core.ingest.embedder import _http_client
from core.retrieval import Stores, search

SYSTEM_PROMPT = (
    "You answer questions about an internal API knowledge base. Use ONLY the context below; never use outside "
    "knowledge. If the context does not contain the answer, say: \"I don't know: this is not in the knowledge base.\" "
    "Be concise. Cite the sources you used in square brackets, like [source, location]."
)
CHAT_TIMEOUT = 90.0


@dataclass
class Context:
    id: str
    source: str
    location: str
    api_key: str | None
    score: float
    text: str
    apis_mentioned: str | None = None


@dataclass
class Answer:
    answer: str
    contexts: list[Context]
    usage: dict[str, int] = field(default_factory=lambda: {"input": 0, "output": 0})


def make_use_model(use: str, settings: Settings | None = None, callbacks: list[Any] | None = None) -> Any:
    """The model of an evaluation LLM use (`eval_answer`, `eval_judge`) with its backup for provider failures
    (core/llm/fallback.py), with the evaluation timeout (90 s); the main has no client retries when a backup exists. `callbacks` count its tokens."""
    from core.agent.model import make_use_model as _make

    settings = settings or get_settings()
    return _make(use, settings, callbacks=callbacks, timeout=max(settings.request_timeout, CHAT_TIMEOUT), max_retries=2)


def make_chat_model(model: str, settings: Settings | None = None, callbacks: list[Any] | None = None,
                    effort: str | None = None) -> ChatOpenAI:
    """One ChatOpenAI on OpenRouter (same base URL / key / IPv4 option as the embeddings), no backup."""
    settings = settings or get_settings()
    if not settings.openrouter_api_key:
        raise ValueError("OPENROUTER_API_KEY is not set; add it to backend/.env")
    if not model:
        raise ValueError("chat model is not set; pick one in the profile's LLM step")
    sync_client = _http_client(settings)
    async_client = None
    if sync_client is not None:
        async_client = httpx.AsyncClient(
            transport=httpx.AsyncHTTPTransport(local_address="0.0.0.0"), timeout=max(settings.request_timeout, CHAT_TIMEOUT)
        )
        sync_client = httpx.Client(
            transport=httpx.HTTPTransport(local_address="0.0.0.0"), timeout=max(settings.request_timeout, CHAT_TIMEOUT)
        )
    return ChatOpenAI(
        model=model, base_url=settings.openrouter_base_url,
        api_key=settings.openrouter_api_key,  # type: ignore[arg-type]
        timeout=max(settings.request_timeout, CHAT_TIMEOUT), max_retries=2,
        http_client=sync_client, http_async_client=async_client, callbacks=callbacks,
        reasoning_effort=(effort if effort is not None else settings.llm_eval_answer_effort) or None,
    )


def retrieve_contexts(
    question: str, modes: Sequence[str], k: int, fusion_weight: float | None, stores: Stores,
    settings: Settings | None = None,
) -> list[Context]:
    """Retrieve with the profile's modes/k: the fused list when hybrid is on, else the first mode. Full chunk text
    is read from the vector store (search hits only carry a 300 character snippet)."""
    settings = settings or get_settings()
    if fusion_weight is not None:
        settings = dataclasses.replace(settings, fusion_weight=fusion_weight)
    report = search(question, list(modes), k, stores=stores, settings=settings)
    mode = "hybrid" if "hybrid" in report.hits else report.modes[0]
    hits = report.hits[mode]
    full: dict[str, str] = {}
    if hits:
        try:
            full = {i: d.page_content for i, d in stores.vector.get([h.id for h in hits])}
        except Exception:  # noqa: BLE001  snippet fallback
            full = {}
    return [
        Context(id=h.id, source=h.source, location=h.location, api_key=h.metadata.get("api_key"), score=h.score,
                text=full.get(h.id, h.snippet), apis_mentioned=h.metadata.get("apis_mentioned"))
        for h in hits
    ]


def format_context(contexts: Sequence[Context]) -> str:
    return "\n\n".join(f"[{i}] source: {c.source}, location: {c.location}\n{c.text}" for i, c in enumerate(contexts, 1))


def generate(question: str, contexts: Sequence[Context], llm: BaseChatModel) -> tuple[str, dict[str, int]]:
    msg = llm.invoke([
        SystemMessage(content=SYSTEM_PROMPT),
        HumanMessage(content=f"Context:\n{format_context(contexts) or '(no context found)'}\n\nQuestion: {question}"),
    ])
    usage = getattr(msg, "usage_metadata", None) or {}
    text = msg.content if isinstance(msg.content, str) else "".join(
        p.get("text", "") if isinstance(p, dict) else str(p) for p in msg.content
    )
    return text.strip(), {"input": int(usage.get("input_tokens", 0)), "output": int(usage.get("output_tokens", 0))}


def answer_question(
    question: str, modes: Sequence[str], k: int, fusion_weight: float | None, stores: Stores, llm: BaseChatModel,
    settings: Settings | None = None,
) -> Answer:
    contexts = retrieve_contexts(question, modes, k, fusion_weight, stores, settings)
    text, usage = generate(question, contexts, llm)
    return Answer(text, contexts, usage)
