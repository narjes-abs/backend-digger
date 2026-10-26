import math

from core.eval import ragas_metrics as rm
from core.eval.ragas_metrics import RagasInput, score_row, score_rows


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
