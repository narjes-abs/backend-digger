"""Embeddings on OpenRouter (OpenAI-compatible) plus ordered, retried, thread-pooled batching."""

import threading
import time
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor, as_completed

import httpx
from langchain_core.embeddings import Embeddings
from langchain_openai import OpenAIEmbeddings

from core.config import Settings, get_settings
from core.logs.run_context import submit_in_context


class EmbeddingError(Exception):
    """Embedding could not be produced (missing key, or a batch kept failing)."""


def make_embeddings(settings: Settings | None = None) -> Embeddings:
    settings = settings or get_settings()
    if not settings.openrouter_api_key:
        raise EmbeddingError("OPENROUTER_API_KEY is not set; add it to backend/.env")
    if not settings.embedding_model:
        raise EmbeddingError("EMBEDDING_MODEL is not set; add it to backend/.env")
    return OpenAIEmbeddings(
        model=settings.embedding_model,
        base_url=settings.openrouter_base_url,
        api_key=settings.openrouter_api_key,  # type: ignore[arg-type]  # plain str is accepted
        check_embedding_ctx_length=False,  # send raw text; tiktoken token counting is OpenAI-only
        max_retries=0,  # retries are handled in embed_in_batches
        request_timeout=settings.request_timeout,
        http_client=_http_client(settings),
    )


def _http_client(settings: Settings) -> httpx.Client | None:
    """Default client, or one bound to IPv4 when FORCE_IPV4=1 (see core/config.py)."""
    if not settings.force_ipv4:
        return None
    return httpx.Client(transport=httpx.HTTPTransport(local_address="0.0.0.0"), timeout=settings.request_timeout)


def _embed_with_retry(
    embeddings: Embeddings, batch: list[str], tries: int, backoff: float, limiter: threading.Semaphore | None = None,
) -> list[list[float]]:
    last: Exception | None = None
    for attempt in range(tries):
        try:
            if limiter is None:
                return embeddings.embed_documents(batch)
            with limiter:  # shared cap on calls in flight when several files embed at once
                return embeddings.embed_documents(batch)
        except Exception as exc:  # noqa: BLE001  transient network / rate-limit errors
            last = exc
            if attempt < tries - 1:
                time.sleep(backoff * (2**attempt))
    raise EmbeddingError(f"embedding failed after {tries} tries: {type(last).__name__}: {last}") from last


def embed_in_batches(
    embeddings: Embeddings,
    texts: Sequence[str],
    batch_size: int = 32,
    max_workers: int = 4,
    on_batch: Callable[[int, int], None] | None = None,
    tries: int = 3,
    backoff: float = 0.5,
    limiter: threading.Semaphore | None = None,
) -> list[list[float]]:
    """Embed texts in parallel batches; result order equals input order. `on_batch(done, total)` counts texts."""
    texts = list(texts)
    total = len(texts)
    if total == 0:
        return []
    size = max(1, batch_size)
    batches = [(i, texts[i : i + size]) for i in range(0, total, size)]
    results: dict[int, list[list[float]]] = {}
    done = 0
    with ThreadPoolExecutor(max_workers=max(1, max_workers)) as pool:
        futures = {submit_in_context(pool, _embed_with_retry, embeddings, b, tries, backoff, limiter): (i, len(b)) for i, b in batches}
        try:
            for fut in as_completed(futures):
                start, count = futures[fut]
                results[start] = fut.result()
                done += count
                if on_batch:
                    on_batch(done, total)
        except BaseException:
            for f in futures:
                f.cancel()
            raise
    return [vec for start, _ in batches for vec in results[start]]
