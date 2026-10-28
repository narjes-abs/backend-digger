"""RAGAs wrapper: faithfulness, answer_relevancy, context_precision, context_recall per row, plus the optional
generation metrics semantic_similarity and factual_correctness (both compare the answer with the reference answer).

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

from pydantic import BaseModel, Field, create_model

METRICS = ("faithfulness", "answer_relevancy", "context_precision", "context_recall")  # the default selection
OPTIONAL_METRICS = ("semantic_similarity", "factual_correctness")  # only scored when chosen; need a reference answer
ALL_METRICS = (*METRICS, *OPTIONAL_METRICS)  # canonical order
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
    if name in OPTIONAL_METRICS:  # answer vs reference answer: no contexts needed, skipped without a reference
        return not (has_answer and has_ref)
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


class _Claim(BaseModel):
    statement: str
    supported: bool


class _ChunkVerdict(BaseModel):
    index: int
    useful: bool


class _RefSentence(BaseModel):
    sentence: str
    found: bool


class JudgeVerdicts(BaseModel):
    """What the single judge call returns: verdicts only, every number is computed in code."""

    claims: list[_Claim] = Field(default_factory=list)
    chunks: list[_ChunkVerdict] = Field(default_factory=list)
    reference_sentences: list[_RefSentence] = Field(default_factory=list)
    generated_question: str = ""


class JudgeVerdictsFull(JudgeVerdicts):
    """JudgeVerdicts plus the two lists factual_correctness reads; kept apart so the default four-metric judge call
    (and its schema) stay exactly as they were."""

    answer_claims: list[_Claim] = Field(default_factory=list)  # ANSWER claims: supported = the REFERENCE backs them
    reference_claims: list[_Claim] = Field(default_factory=list)  # REFERENCE claims: supported = the ANSWER states them


_JUDGE_HEAD = """You are a strict evaluation judge for a retrieval-augmented answering system. Judge only from the \
material below and return the requested verdicts, never scores.

QUESTION:
{question}
"""

# metric -> (JudgeVerdicts field, material it needs, instruction line)
_PARTS: dict[str, tuple[str, tuple[str, ...], str]] = {
    "faithfulness": ("claims", ("answer", "chunks", "facts"),
                     ("- claims: split the ANSWER into atomic claims. supported is true only if the retrieved chunks or "
                     "tool facts support the claim.")),
    "context_precision": ("chunks", ("chunks", "reference"),
                          ("- chunks: one entry per numbered chunk (index as numbered). useful is true if the chunk "
                          "helps to arrive at the REFERENCE ANSWER.")),
    "context_recall": ("reference_sentences", ("chunks", "reference"),
                       ("- reference_sentences: split the REFERENCE ANSWER into sentences. found is true if the sentence "
                       "can be attributed to the retrieved chunks alone (not the tool facts).")),
    "answer_relevancy": ("generated_question", ("answer",),
                         ("- generated_question: the question the ANSWER would respond to, written from the ANSWER alone "
                         "without looking at the QUESTION.")),
    "factual_correctness": ("answer_claims", ("answer", "reference"),
                            ("- answer_claims: split the ANSWER into atomic claims. supported is true only if the "
                            "REFERENCE ANSWER backs the claim.\n"
                            "- reference_claims: split the REFERENCE ANSWER into atomic claims. supported is true only "
                            "if the ANSWER states the claim.")),
}
# metric -> every JudgeVerdicts field it reads (the line above names the first; factual_correctness reads two)
_FIELDS = {n: (p[0],) for n, p in _PARTS.items()} | {"factual_correctness": ("answer_claims", "reference_claims")}
_NO_JUDGE = ("semantic_similarity",)  # scored from embeddings alone: no judge call
_SECTIONS = {
    "answer": "ANSWER:\n{answer}",
    "chunks": "RETRIEVED CHUNKS (numbered):\n{chunks}",
    "facts": "TOOL FACTS (results the answerer saw; they count as context for the claims verdicts only):\n{facts}",
    "reference": "REFERENCE ANSWER:\n{reference}",
}


def _judge_prompt(inp: RagasInput, names: tuple[str, ...] = METRICS) -> str:
    """The judge prompt for the requested metrics only: just the material and the verdict lists they need."""
    chunks = "\n".join(f"[{i}] {c}" for i, c in enumerate(inp.contexts)) or "(none)"
    facts = "\n".join(f"- {f}" for f in inp.tool_facts) or "(none)"
    wanted = [n for n in ALL_METRICS if n in names and n in _PARTS]
    needs = [k for k in _SECTIONS if any(k in _PARTS[n][1] for n in wanted)]
    parts = [_JUDGE_HEAD.format(question=inp.question)]
    parts += [_SECTIONS[k].format(answer=inp.answer or "(none)", chunks=chunks, facts=facts,
                                  reference=inp.reference or "(none)") for k in needs]
    lines = [_PARTS[n][2] for n in wanted]
    return "\n\n".join(parts) + "\n\nReturn:\n" + "\n".join(lines) + \
        '\nUse empty lists for a section whose input is empty or "(none)".'


def _verdict_schema(names: tuple[str, ...]) -> type[BaseModel]:
    """JudgeVerdicts, cut down to the fields the requested metrics need (the four standard ones: JudgeVerdicts itself)."""
    keep = {f for n in ALL_METRICS if n in names and n in _FIELDS for f in _FIELDS[n]}
    if keep == set(JudgeVerdicts.model_fields):
        return JudgeVerdicts  # the four standard metrics
    fields: dict[str, Any] = {}
    for f, info in JudgeVerdictsFull.model_fields.items():
        if f in keep:
            fields[f] = (info.annotation, Field(default_factory=list) if info.default_factory else info.default)
    return create_model("JudgeVerdictsSubset", **fields)


def average_precision(useful: list[bool]) -> float:
    """RAGAs context precision: sum of precision@i over the useful positions, divided by the number of useful chunks."""
    verdicts = [1 if u else 0 for u in useful]
    total = sum(verdicts)
    if not total:
        return 0.0
    return sum(sum(verdicts[: i + 1]) / (i + 1) * v for i, v in enumerate(verdicts)) / total


def _cosine(a: list[float], b: list[float]) -> float:
    na, nb = math.sqrt(sum(x * x for x in a)), math.sqrt(sum(x * x for x in b))
    return sum(x * y for x, y in zip(a, b, strict=False)) / (na * nb) if na and nb else float("nan")


def single_call_scorer(llm: Any, embeddings: Any, names: tuple[str, ...] = METRICS) -> Scorer:
    """Scorer that judges the requested metrics (default the four standard ones) with ONE structured-output call per question (the
    call is shared by the concurrent metric lookups of a row) that asks only for what those metrics need. The judge
    returns verdicts; the scores are computed here."""
    schema = _verdict_schema(names)
    judge = llm.with_structured_output(schema)
    calls: dict[int, tuple[RagasInput, asyncio.Future]] = {}

    async def verdicts_for(inp: RagasInput) -> JudgeVerdictsFull:
        hit = calls.get(id(inp))
        if hit is None:  # no await between the check and the set, so one call per input
            fut = asyncio.get_running_loop().create_future()
            calls[id(inp)] = (inp, fut)
            try:
                got = await judge.ainvoke(_judge_prompt(inp, names))
                fut.set_result(got if isinstance(got, JudgeVerdictsFull)
                               else JudgeVerdictsFull.model_validate(got.model_dump() if isinstance(got, BaseModel) else got))
            except Exception as exc:  # noqa: BLE001  every waiting metric sees the same failure
                fut.set_exception(exc)
                fut.exception()  # mark retrieved so an unawaited future does not warn
        else:
            fut = hit[1]
        return await fut

    async def score(name: str, inp: RagasInput) -> float | tuple[float, str | None]:
        if name == "semantic_similarity":  # cosine of the answer and reference embeddings; no judge call
            a, b = await asyncio.gather(embeddings.aembed_query(inp.answer or ""), embeddings.aembed_query(inp.reference or ""))
            return _cosine(list(a), list(b))
        v = await verdicts_for(inp)
        if name == "factual_correctness":  # F1 of claim precision (answer vs reference) and recall (reference vs answer)
            if not v.answer_claims or not v.reference_claims:
                return float("nan")
            p = sum(c.supported for c in v.answer_claims) / len(v.answer_claims)
            r = sum(c.supported for c in v.reference_claims) / len(v.reference_claims)
            return 2 * p * r / (p + r) if p + r else 0.0
        if name == "faithfulness":
            if not v.claims:
                return float("nan"), None
            bad = [c.statement for c in v.claims if not c.supported]
            return (len(v.claims) - len(bad)) / len(v.claims), (
                "unsupported: " + " | ".join(b[:200] for b in bad)) if bad else None
        if name == "context_recall":
            if not v.reference_sentences:
                return float("nan")
            return sum(s.found for s in v.reference_sentences) / len(v.reference_sentences)
        if name == "context_precision":
            useful = {c.index for c in v.chunks if c.useful}
            return average_precision([i in useful for i in range(len(inp.contexts))])
        if name == "answer_relevancy":
            if not v.generated_question.strip():
                return float("nan")
            a, b = await asyncio.gather(embeddings.aembed_query(inp.question),
                                        embeddings.aembed_query(v.generated_question))
            return _cosine(list(a), list(b))
        raise KeyError(name)

    return score


def _build_metrics(m: Any, r_llm: Any, r_emb: Any) -> dict[str, Any]:
    return {
        "faithfulness": m.Faithfulness(llm=r_llm),
        "answer_relevancy": m.ResponseRelevancy(llm=r_llm, embeddings=r_emb, strictness=1),
        "context_precision": m.LLMContextPrecisionWithReference(llm=r_llm),
        "context_recall": m.LLMContextRecall(llm=r_llm),
        "semantic_similarity": m.SemanticSimilarity(embeddings=r_emb),
        "factual_correctness": m.FactualCorrectness(llm=r_llm),
    }


STOPPED_NOTE = "skipped: the run was stopped"


async def _score_row(inp: RagasInput, scorer: Scorer, names: tuple[str, ...],
                     should_stop: Callable[[], bool] | None = None) -> RowScores:
    out = RowScores()

    async def one(name: str) -> None:
        out.metrics[name], out.notes[name] = None, None
        if _missing(name, inp):
            return
        if should_stop is not None and should_stop():
            out.notes[name] = STOPPED_NOTE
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
    on_row: Callable[[int], None] | None = None, should_stop: Callable[[], bool] | None = None,
) -> list[RowScores]:
    """Score many rows on ONE event loop (an async HTTP client must not outlive its loop). `on_row(index)` is
    called when a row finishes. `should_stop()` is asked before every judge call; once it says yes the remaining
    metrics are left empty with a note and no more judge calls are made."""

    async def run() -> list[RowScores]:
        sem = asyncio.Semaphore(max(1, concurrency))

        async def one(i: int, inp: RagasInput) -> RowScores:
            async with sem:
                res = await _score_row(inp, scorer, names, should_stop)
            if on_row:
                on_row(i)
            return res

        return list(await asyncio.gather(*(one(i, inp) for i, inp in enumerate(inputs))))

    return asyncio.run(run())
