import asyncio
import math

import pytest

from core.eval import ragas_metrics as rm
from core.eval.ragas_metrics import (
    JudgeVerdicts,
    RagasInput,
    average_precision,
    score_row,
    score_rows,
    single_call_scorer,
)


def _scorer(values):
    async def scorer(name, inp):
        v = values[name]
        if isinstance(v, Exception):
            raise v
        return v

    return scorer


FULL = RagasInput("q", "answer", ["ctx"], "reference")


def test_scores_all_four():
    s = score_row(FULL, _scorer({n: 0.5 for n in rm.METRICS}))
    assert s.metrics == {n: 0.5 for n in rm.METRICS}
    assert all(v is None for v in s.notes.values())


def test_missing_fields_give_null_not_zero():
    called = []

    async def scorer(name, inp):
        called.append(name)
        return 1.0

    s = score_row(RagasInput("q", None, ["ctx"], None), scorer)
    assert s.metrics == {n: None for n in rm.METRICS} and called == []
    s = score_row(RagasInput("q", "a", [], "ref"), scorer)
    assert s.metrics["faithfulness"] is None and s.metrics["answer_relevancy"] == 1.0
    assert s.metrics["context_recall"] is None


def test_failure_and_nan_are_null_with_note():
    s = score_row(FULL, _scorer({"faithfulness": RuntimeError("boom"), "answer_relevancy": math.nan,
                                  "context_precision": 1.5, "context_recall": 0.2}))
    assert s.metrics["faithfulness"] is None and "boom" in s.notes["faithfulness"]
    assert s.metrics["answer_relevancy"] is None
    assert s.metrics["context_precision"] == 1.0  # clamped
    assert s.metrics["context_recall"] == 0.2


def test_score_rows_keeps_order_and_reports_progress():
    seen = []
    inputs = [RagasInput(f"q{i}", "a", ["c"], "r") for i in range(5)]

    async def scorer(name, inp):
        return int(inp.question[1:]) / 10

    out = score_rows(inputs, scorer, ("faithfulness",), concurrency=2, on_row=seen.append)
    assert [o.metrics["faithfulness"] for o in out] == [0.0, 0.1, 0.2, 0.3, 0.4]
    assert sorted(seen) == [0, 1, 2, 3, 4]


def test_real_ragas_scorer_builds_with_fakes():
    """Builds the actual RAGAs metrics with fake LangChain models (no network, nothing is scored)."""
    from langchain_core.embeddings import DeterministicFakeEmbedding
    from langchain_core.language_models.fake_chat_models import FakeListChatModel

    scorer = rm.ragas_scorer(FakeListChatModel(responses=["{}"]), DeterministicFakeEmbedding(size=8))
    assert callable(scorer)


def test_tool_facts_feed_faithfulness_only():
    inp = RagasInput("q", "a", ["chunk"], "r", tool_facts=["fact"])
    assert rm.contexts_for("faithfulness", inp) == ["chunk", "fact"]
    for name in ("answer_relevancy", "context_precision", "context_recall"):
        assert rm.contexts_for(name, inp) == ["chunk"]


def test_faithfulness_can_run_on_tool_facts_alone():
    s = score_row(RagasInput("q", "a", [], "r", tool_facts=["fact"]), _scorer({n: 0.5 for n in rm.METRICS}))
    assert s.metrics["faithfulness"] == 0.5
    assert s.metrics["context_precision"] is None and s.metrics["context_recall"] is None


# ---- single-call judge ----

class _FakeStructured:
    def __init__(self, owner):
        self.owner = owner

    async def ainvoke(self, prompt):
        self.owner.prompts.append(prompt)
        await asyncio.sleep(0)
        if self.owner.error:
            raise self.owner.error
        return self.owner.verdicts


class FakeJudge:
    def __init__(self, verdicts=None, error=None):
        self.verdicts, self.error, self.prompts = verdicts, error, []

    def with_structured_output(self, _schema):
        return _FakeStructured(self)


class FakeEmb:
    def __init__(self, vectors):
        self.vectors = vectors

    async def aembed_query(self, text):
        return self.vectors[text]


VERDICTS = JudgeVerdicts.model_validate({
    "claims": [{"statement": "a", "supported": True}, {"statement": "b", "supported": False}],
    "chunks": [{"index": 0, "useful": False}, {"index": 1, "useful": True}, {"index": 2, "useful": True}],
    "reference_sentences": [{"sentence": "s1", "found": True}, {"sentence": "s2", "found": False},
                            {"sentence": "s3", "found": False}, {"sentence": "s4", "found": True}],
    "generated_question": "gq",
})
EMB = FakeEmb({"q": [1.0, 0.0], "gq": [1.0, 1.0]})


def test_single_call_one_call_per_row_and_numbers():
    judge = FakeJudge(VERDICTS)
    inp = RagasInput("q", "answer", ["c0", "c1", "c2"], "reference", ["fact"])
    res = score_row(inp, single_call_scorer(judge, EMB))
    assert len(judge.prompts) == 1
    assert "[2] c2" in judge.prompts[0] and "- fact" in judge.prompts[0] and "reference" in judge.prompts[0]
    m = res.metrics
    assert m["faithfulness"] == 0.5 and res.notes["faithfulness"] == "unsupported: b"
    assert m["context_recall"] == 0.5
    assert m["context_precision"] == pytest.approx((1 / 2 + 2 / 3) / 2)
    assert m["answer_relevancy"] == pytest.approx(math.sqrt(0.5))


def test_single_call_is_per_input_across_rows():
    judge = FakeJudge(VERDICTS)
    rows_ = [RagasInput("q", "a", ["c0", "c1", "c2"], "r") for _ in range(3)]
    out = score_rows(rows_, single_call_scorer(judge, EMB))
    assert len(judge.prompts) == 3 and all(r.metrics["faithfulness"] == 0.5 for r in out)


def test_average_precision_matches_ragas_and_handles_no_useful_chunks():
    assert average_precision([True, False, True]) == pytest.approx((1 + 2 / 3) / 2)
    assert average_precision([False, False]) == 0.0
    assert average_precision([]) == 0.0


def test_no_useful_chunks_scores_zero_and_no_claims_is_null():
    judge = FakeJudge(JudgeVerdicts(chunks=[{"index": 0, "useful": False}], reference_sentences=[], claims=[]))
    res = score_row(RagasInput("q", "a", ["c0"], "r"), single_call_scorer(judge, EMB))
    assert res.metrics["context_precision"] == 0.0
    assert res.metrics["faithfulness"] is None and res.metrics["context_recall"] is None
    assert res.metrics["answer_relevancy"] is None  # no generated question


def test_single_call_missing_inputs_stay_null_and_no_call_when_all_missing():
    judge = FakeJudge(VERDICTS)
    res = score_row(RagasInput("q", "a", ["c0"], None), single_call_scorer(judge, EMB))
    assert res.metrics["context_recall"] is None and res.metrics["context_precision"] is None
    assert res.metrics["faithfulness"] == 0.5 and len(judge.prompts) == 1
    judge2 = FakeJudge(VERDICTS)
    res2 = score_row(RagasInput("q", None, [], None), single_call_scorer(judge2, EMB))
    assert all(v is None for v in res2.metrics.values()) and judge2.prompts == []


def test_single_call_failure_notes_every_metric():
    judge = FakeJudge(error=RuntimeError("boom"))
    res = score_row(RagasInput("q", "a", ["c0"], "r"), single_call_scorer(judge, EMB))
    assert all(v is None for v in res.metrics.values())
    assert all(n.startswith("failed: RuntimeError: boom") for n in res.notes.values())
    assert len(judge.prompts) == 1


# ---- subset of metrics ----

def test_single_call_subset_asks_only_for_what_it_needs():
    judge = FakeJudge(VERDICTS)
    inp = RagasInput("q", "answer", ["c0", "c1", "c2"], "reference", ["fact"])
    res = score_row(inp, single_call_scorer(judge, EMB, ("context_recall",)), ("context_recall",))
    assert list(res.metrics) == ["context_recall"] and res.metrics["context_recall"] == 0.5
    assert len(judge.prompts) == 1
    p = judge.prompts[0]
    assert "reference_sentences" in p and "REFERENCE ANSWER" in p and "[2] c2" in p
    assert "claims" not in p and "generated_question" not in p and "- chunks:" not in p
    assert "ANSWER:\nanswer" not in p and "TOOL FACTS" not in p


def test_single_call_subset_schema_and_prompt_per_metric():
    from core.eval.ragas_metrics import _judge_prompt, _verdict_schema

    assert _verdict_schema(rm.METRICS) is JudgeVerdicts
    assert set(_verdict_schema(("faithfulness", "answer_relevancy")).model_fields) == {"claims", "generated_question"}
    inp = RagasInput("q", "answer", ["c0"], "reference", ["fact"])
    p = _judge_prompt(inp, ("answer_relevancy",))
    assert "generated_question" in p and "claims" not in p and "RETRIEVED CHUNKS" not in p and "REFERENCE" not in p
    assert "- chunks:" in _judge_prompt(inp, ("context_precision",))


def test_single_call_subset_still_scores_and_calls_once_per_row():
    judge = FakeJudge(VERDICTS)
    names = ("faithfulness", "answer_relevancy")
    out = score_rows([RagasInput("q", "a", ["c0"], None)] * 1, single_call_scorer(judge, EMB, names), names)
    assert len(judge.prompts) == 1
    assert out[0].metrics["faithfulness"] == 0.5 and out[0].metrics["answer_relevancy"] == pytest.approx(math.sqrt(0.5))
    assert set(out[0].metrics) == set(names)


def test_subset_makes_no_call_when_the_chosen_metric_cannot_be_scored():
    judge = FakeJudge(VERDICTS)
    res = score_row(RagasInput("q", "a", ["c0"], None), single_call_scorer(judge, EMB, ("context_recall",)),
                    ("context_recall",))
    assert res.metrics == {"context_recall": None} and judge.prompts == []


# ---- optional generation metrics: semantic_similarity, factual_correctness ----

class _VecEmb:
    """Fake embeddings: a fixed vector per text, so the cosine is known."""

    def __init__(self, vecs):
        self.vecs = vecs
        self.asked = []

    async def aembed_query(self, text):
        self.asked.append(text)
        return self.vecs[text]


def test_optional_metrics_are_not_in_the_default_selection():
    assert rm.METRICS == ("faithfulness", "answer_relevancy", "context_precision", "context_recall")
    assert rm.OPTIONAL_METRICS == ("semantic_similarity", "factual_correctness")
    assert rm.ALL_METRICS == (*rm.METRICS, *rm.OPTIONAL_METRICS)


def test_semantic_similarity_is_the_cosine_and_needs_no_judge_call():
    judge = FakeJudge(VERDICTS)
    emb = _VecEmb({"answer": [1.0, 0.0], "reference": [1.0, 1.0]})
    names = ("semantic_similarity",)
    res = score_row(RagasInput("q", "answer", [], "reference"), single_call_scorer(judge, emb, names), names)
    assert res.metrics["semantic_similarity"] == pytest.approx(math.sqrt(0.5))
    assert judge.prompts == [] and emb.asked == ["answer", "reference"]


def test_factual_correctness_is_the_f1_of_claim_precision_and_recall():
    from core.eval.ragas_metrics import JudgeVerdictsFull

    v = JudgeVerdictsFull.model_validate({
        "answer_claims": [{"statement": "a", "supported": True}, {"statement": "b", "supported": False}],  # precision 0.5
        "reference_claims": [{"statement": "r", "supported": True}, {"statement": "s", "supported": True},
                             {"statement": "t", "supported": True}, {"statement": "u", "supported": False}],  # recall 0.75
    })
    judge = FakeJudge(v)
    names = ("factual_correctness",)
    res = score_row(RagasInput("q", "answer", [], "reference"), single_call_scorer(judge, EMB, names), names)
    assert res.metrics["factual_correctness"] == pytest.approx(2 * 0.5 * 0.75 / 1.25)
    assert len(judge.prompts) == 1 and "REFERENCE ANSWER" in judge.prompts[0] and "ANSWER:\nanswer" in judge.prompts[0]
    assert "RETRIEVED CHUNKS" not in judge.prompts[0]


def test_factual_correctness_with_no_claims_is_null_and_zero_overlap_is_zero():
    from core.eval.ragas_metrics import JudgeVerdictsFull

    names = ("factual_correctness",)
    empty = score_row(RagasInput("q", "a", [], "r"), single_call_scorer(FakeJudge(JudgeVerdictsFull()), EMB, names), names)
    assert empty.metrics["factual_correctness"] is None
    none_match = JudgeVerdictsFull.model_validate({"answer_claims": [{"statement": "a", "supported": False}],
                                                   "reference_claims": [{"statement": "r", "supported": False}]})
    zero = score_row(RagasInput("q", "a", [], "r"), single_call_scorer(FakeJudge(none_match), EMB, names), names)
    assert zero.metrics["factual_correctness"] == 0.0


def test_optional_metrics_are_skipped_cleanly_without_a_reference_or_answer():
    judge = FakeJudge(VERDICTS)
    names = rm.OPTIONAL_METRICS
    scorer = single_call_scorer(judge, EMB, names)
    no_ref = score_row(RagasInput("q", "answer", ["c"], None), scorer, names)
    no_answer = score_row(RagasInput("q", None, ["c"], "reference"), scorer, names)
    assert no_ref.metrics == {n: None for n in names} == no_answer.metrics
    assert judge.prompts == [] and all(v is None for v in no_ref.notes.values())


def test_verdict_schema_and_prompt_for_factual_correctness_only():
    from core.eval.ragas_metrics import _judge_prompt, _verdict_schema

    assert set(_verdict_schema(("factual_correctness",)).model_fields) == {"answer_claims", "reference_claims"}
    assert set(_verdict_schema(("semantic_similarity",)).model_fields) == set()
    p = _judge_prompt(RagasInput("q", "answer", ["c0"], "reference"), ("factual_correctness",))
    assert "answer_claims" in p and "reference_claims" in p and "generated_question" not in p
    assert "- claims:" not in p


def test_stock_ragas_builds_the_optional_metrics_without_a_call():
    import warnings

    from langchain_core.embeddings import DeterministicFakeEmbedding

    from core.eval.ragas_metrics import _build_metrics, _import_ragas

    m, _, LLMWrap, EmbWrap = _import_ragas()

    class _Chat:  # never called: building a metric must not need the network
        pass

    with warnings.catch_warnings():
        warnings.simplefilter("ignore", DeprecationWarning)
        built = _build_metrics(m, LLMWrap(_Chat()), EmbWrap(DeterministicFakeEmbedding(size=4)))
    assert {"semantic_similarity", "factual_correctness"} <= set(built)
