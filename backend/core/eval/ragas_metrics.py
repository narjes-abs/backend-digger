"""RAGAs wrapper: faithfulness, answer_relevancy, context_precision, context_recall per row.

ragas 0.4.3 (legacy LangChain-wrapper metrics): Faithfulness, ResponseRelevancy, LLMContextPrecisionWithReference,
LLMContextRecall, with LangchainLLMWrapper / LangchainEmbeddingsWrapper. A metric whose input is missing (no
reference, no answer, no contexts) or that fails is None, never 0. RAGAs does not expose the judge's reasoning
through these metrics, so `notes` hold an error message when a metric failed; for faithfulness, the statements the
judge could not support (otherwise None).
"""

import asyncio
import math
import sys
import types
import warnings
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

METRICS = ("faithfulness", "answer_relevancy", "context_precision", "context_recall")
Scorer = Callable[[str, "RagasInput"], Awaitable[float | tuple[float, str | None]]]


@dataclass
class RagasInput:
    question: str
    answer: str | None
    contexts: list[str]
    reference: str | None
    tool_facts: list[str] = field(default_factory=list)  # tool results the agent saw: judged for faithfulness only


@dataclass
class RowScores:
    metrics: dict[str, float | None] = field(default_factory=dict)
    notes: dict[str, str | None] = field(default_factory=dict)


def contexts_for(name: str, inp: RagasInput) -> list[str]:
    """Faithfulness asks whether the answer is supported by everything the answerer saw (chunks + tool facts).
    Context precision/recall judge retrieval, so they get the retrieved chunks only: tool facts are low-relevance
    by design and would drag precision down."""
    return [*inp.contexts, *inp.tool_facts] if name == "faithfulness" else list(inp.contexts)


def _missing(name: str, inp: RagasInput) -> bool:
    has_answer = bool(inp.answer and inp.answer.strip())
    has_ctx = any(c.strip() for c in contexts_for(name, inp))
    has_ref = bool(inp.reference and inp.reference.strip())
    if name == "faithfulness":
        return not (has_answer and has_ctx)
    if name == "answer_relevancy":
        return not has_answer
    return not (has_ref and has_ctx)  # context_precision, context_recall


def _import_ragas():
    """ragas 0.4.3 imports `langchain_community.chat_models.vertexai`, which langchain-community 0.4 removed.
    Vertex is not used here, so a stub keeps the import working."""
    name = "langchain_community.chat_models.vertexai"
    if name not in sys.modules:
        try:
            __import__(name)
        except ImportError:
            stub = types.ModuleType(name)
            stub.ChatVertexAI = type("ChatVertexAI", (), {})  # type: ignore[attr-defined]
            sys.modules[name] = stub
    import ragas.metrics as m
    from ragas import SingleTurnSample
    from ragas.embeddings import LangchainEmbeddingsWrapper
    from ragas.llms import LangchainLLMWrapper

    return m, SingleTurnSample, LangchainLLMWrapper, LangchainEmbeddingsWrapper


def ragas_scorer(llm: Any, embeddings: Any) -> Scorer:
    """Scorer backed by RAGAs; `llm` is a LangChain chat model, `embeddings` a LangChain Embeddings."""
    m, SingleTurnSample, LLMWrap, EmbWrap = _import_ragas()
    r_llm, r_emb = LLMWrap(llm), EmbWrap(embeddings)
    with warnings.catch_warnings():  # 'ragas.metrics' names are deprecated for v1.0; these are the LangChain-compatible ones
        warnings.simplefilter("ignore", DeprecationWarning)
        metrics = _build_metrics(m, r_llm, r_emb)

    async def score(name: str, inp: RagasInput) -> float | tuple[float, str | None]:
        sample = SingleTurnSample(
            user_input=inp.question, response=inp.answer, retrieved_contexts=contexts_for(name, inp), reference=inp.reference
        )
        if name == "faithfulness":  # same steps as Faithfulness._ascore, but keep the unsupported statements as a note
            return await _faithfulness_with_note(metrics[name], sample)
        return float(await metrics[name].single_turn_ascore(sample))

    return score


async def _faithfulness_with_note(metric: Any, sample: Any) -> tuple[float, str | None]:
    """RAGAs faithfulness (statements -> verdicts -> share supported) plus the statements the judge could not
    support, as a note ("unsupported: ...; ..."), so a low score can be traced to the claims that failed."""
    row = sample.to_dict()
    statements = (await metric._create_statements(row, None)).statements
    if not statements:
        return float("nan"), None
    verdicts = await metric._create_verdicts(row, statements, None)
    score = float(metric._compute_score(verdicts))
    bad = [v.statement for v in verdicts.statements if not v.verdict]
    return score, ("unsupported: " + " | ".join(b[:200] for b in bad)) if bad else None


def _build_metrics(m: Any, r_llm: Any, r_emb: Any) -> dict[str, Any]:
    return {
        "faithfulness": m.Faithfulness(llm=r_llm),
        "answer_relevancy": m.ResponseRelevancy(llm=r_llm, embeddings=r_emb, strictness=1),
        "context_precision": m.LLMContextPrecisionWithReference(llm=r_llm),
        "context_recall": m.LLMContextRecall(llm=r_llm),
    }


async def _score_row(inp: RagasInput, scorer: Scorer, names: tuple[str, ...]) -> RowScores:
    out = RowScores()

    async def one(name: str) -> None:
        out.metrics[name], out.notes[name] = None, None
        if _missing(name, inp):
            return
        try:
            got = await scorer(name, inp)
            v, note = (float(got[0]), got[1]) if isinstance(got, tuple) else (float(got), None)
            out.notes[name] = note
        except Exception as exc:  # noqa: BLE001  one failing metric must not sink the row
            out.notes[name] = f"failed: {type(exc).__name__}: {str(exc)[:160]}"
            return
        out.metrics[name] = None if math.isnan(v) else max(0.0, min(1.0, v))

    await asyncio.gather(*(one(n) for n in names))
    return RowScores({n: out.metrics[n] for n in names}, {n: out.notes[n] for n in names})


def score_row(inp: RagasInput, scorer: Scorer, names: tuple[str, ...] = METRICS) -> RowScores:
    """Score one row (blocking; safe to call from a worker thread)."""
    return asyncio.run(_score_row(inp, scorer, names))


def score_rows(
    inputs: list[RagasInput], scorer: Scorer, names: tuple[str, ...] = METRICS, concurrency: int = 4,
    on_row: Callable[[int], None] | None = None,
) -> list[RowScores]:
    """Score many rows on ONE event loop (an async HTTP client must not outlive its loop). `on_row(index)` is
    called when a row finishes."""

    async def run() -> list[RowScores]:
        sem = asyncio.Semaphore(max(1, concurrency))

        async def one(i: int, inp: RagasInput) -> RowScores:
            async with sem:
                res = await _score_row(inp, scorer, names)
            if on_row:
                on_row(i)
            return res

        return list(await asyncio.gather(*(one(i, inp) for i, inp in enumerate(inputs))))

    return asyncio.run(run())
