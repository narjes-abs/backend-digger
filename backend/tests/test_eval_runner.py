import dataclasses

import pytest
from langchain_core.documents import Document
from langchain_core.embeddings import DeterministicFakeEmbedding
from langchain_core.language_models.fake_chat_models import FakeListChatModel

from core.agent.runtime import AgentRuntime
from core.config import get_settings
from core.eval import simple_rag
from core.eval.run_store import EvalRunStore
from core.eval.runner import EvalConfig, run_eval
from core.eval.testset import TestItem
from core.retrieval import Stores
from core.storage import ChromaVectorStore, SQLiteKeywordStore

CHUNKS = {
    "d:0": ("POST /v2/checkout\nPays for the cart and creates the order.", {"source": "api.json", "location": "p0", "api_key": "POST /v2/checkout"}),
    "d:1": ("GET /v2/orders/{orderId}\nReturns one order.", {"source": "api.json", "location": "p1", "api_key": "GET /v2/orders/{orderId}"}),
    "d:2": ("Rate limits: 120 requests per minute.", {"source": "limits.md", "location": "document"}),
}


@pytest.fixture
def stores(tmp_data_dir):
    vec = ChromaVectorStore(DeterministicFakeEmbedding(size=64), tmp_data_dir / "chroma", "tests_chunks")
    vec.upsert_documents([Document(page_content=t, metadata=m) for t, m in CHUNKS.values()], list(CHUNKS))
    kw = SQLiteKeywordStore(tmp_data_dir / "kw.sqlite")
    kw.upsert(list(CHUNKS), [t for t, _ in CHUNKS.values()], [m for _, m in CHUNKS.values()])
    yield Stores(vec, kw)
    kw.close()


@pytest.fixture
def settings():
    return dataclasses.replace(get_settings(), min_similarity=0.0, llm_eval_answer_model="chat-x", llm_eval_judge_model="judge-x",
                               retrieval_modes=("semantic", "keyword", "hybrid"))


ITEMS = [
    TestItem(id="q1", question="How do I checkout a cart? POST /v2/checkout", expected_apis=["POST /v2/checkout"], reference="r1"),
    TestItem(id="q2", question="rate limits per minute", expected_apis=[], reference="r2"),
]


async def fake_scorer(name, inp):
    return {"faithfulness": 0.9, "answer_relevancy": 0.8, "context_precision": 0.5, "context_recall": 0.4}[name]


def _chat():
    return FakeListChatModel(responses=["Use POST /v2/checkout [api.json, p0]"])


def test_simple_rag_retrieves_full_text_and_answers(stores, settings):
    ans = simple_rag.answer_question("POST /v2/checkout", ["hybrid"], 3, None, stores, _chat(), settings)
    assert ans.answer.startswith("Use POST")
    assert ans.contexts[0].api_key == "POST /v2/checkout" and "creates the order" in ans.contexts[0].text


def test_simple_rag_uses_first_mode_when_not_hybrid(stores, settings):
    ctx = simple_rag.retrieve_contexts("orders", ["keyword"], 2, None, stores, settings)
    assert ctx and all(c.id in CHUNKS for c in ctx)


def test_run_eval_full(stores, settings, tmp_data_dir):
    store = EvalRunStore(tmp_data_dir / "eval.sqlite", tmp_data_dir / "runs")
    ticks = []
    run = run_eval({"modes": ["hybrid"], "k": 3}, "base", stores=stores, testset=ITEMS, store=store, settings=settings,
                   chat_llm=_chat(), scorer=fake_scorer, on_progress=lambda d, t: ticks.append((d, t)))
    assert run["status"] == "done" and run["config"]["chat_model"] == "chat-x" and run["config"]["k"] == 3
    r1, r2 = run["rows"]
    assert r1["metrics"]["hit_at_k"] == 1.0 and r1["metrics"]["faithfulness"] == 0.9
    assert r2["metrics"]["hit_at_k"] is None  # nothing expected: null, not 0
    assert r1["answer"] and r1["retrieved"][0]["api_key"] == "POST /v2/checkout"
    s = run["summary"]
    assert s["ragas"]["context_recall"] == 0.4 and s["retrieval"]["hit_at_k"] == 1.0
    assert s["status"]["faithfulness"] == "good" and s["status"]["context_recall"] == "bad"
    assert s["weakest"] and s["tokens"]["input"] >= 0
    assert ticks[-1] == (4, 4)
    saved = store.get(run["run_id"])
    assert saved["status"] == "done" and len(saved["rows"]) == 2
    assert (tmp_data_dir / "runs" / f"{run['run_id']}.json").exists()
    assert store.list()[0]["run_id"] == run["run_id"] and "rows" not in store.list()[0]
    assert store.delete(run["run_id"]) and store.get(run["run_id"]) is None


def test_retrieval_only_needs_no_llm(stores, settings):
    run = run_eval({"groups": ["retrieval"], "answerer": "none"}, stores=stores, testset=ITEMS, settings=settings)
    assert run["rows"][0]["answer"] is None and set(run["rows"][0]["metrics"]) == {"hit_at_k", "recall_at_k", "mrr"}
    assert "ragas" not in run["summary"] and run["summary"]["cost_usd"] == 0


def test_answerer_none_leaves_answer_metrics_null(stores, settings):
    run = run_eval({"answerer": "none", "groups": ["ragas"]}, stores=stores, testset=ITEMS, settings=settings,
                   scorer=fake_scorer)
    m = run["rows"][0]["metrics"]
    assert m["faithfulness"] is None and m["answer_relevancy"] is None and m["context_recall"] == 0.4
    assert run["summary"]["ragas"]["faithfulness"] is None


def test_row_error_is_recorded_and_run_continues(stores, settings):
    class Boom(FakeListChatModel):
        def _call(self, messages, *a, **k):
            if "rate limits" in messages[-1].content.split("Question:")[-1]:
                raise RuntimeError("llm down")
            return super()._call(messages, *a, **k)

    run = run_eval({}, stores=stores, testset=ITEMS, settings=settings, chat_llm=Boom(responses=["ok"]), scorer=fake_scorer)
    assert run["status"] == "done"
    assert "llm down" in run["rows"][1]["error"] and run["rows"][1]["metrics"]["faithfulness"] is None
    assert run["rows"][0]["error"] is None


def test_cost_cap_stops_the_run(stores, settings):
    class Pricey(FakeListChatModel):
        def invoke(self, *a, **k):
            msg = super().invoke(*a, **k)
            msg.usage_metadata = {"input_tokens": 1_000_000, "output_tokens": 0, "total_tokens": 1_000_000}
            return msg

    run = run_eval({}, stores=stores, testset=ITEMS * 1 + [ITEMS[0].model_copy(update={"id": "q3"})], settings=settings,
                   chat_llm=Pricey(responses=["x"]), scorer=fake_scorer, max_cost_usd=0.1, workers=1)
    assert run["status"] == "failed" and "cost cap" in run["error"]
    assert any("skipped" in (r["error"] or "") for r in run["rows"])


def test_cost_from_usage(stores, settings):
    class Usage(FakeListChatModel):
        def invoke(self, *a, **k):
            msg = super().invoke(*a, **k)
            msg.usage_metadata = {"input_tokens": 1000, "output_tokens": 500, "total_tokens": 1500}
            return msg

    run = run_eval({}, stores=stores, testset=ITEMS[:1], settings=settings, chat_llm=Usage(responses=["x"]), scorer=fake_scorer)
    assert run["summary"]["tokens"] == {"input": 1000, "output": 500}
    assert run["summary"]["cost_usd"] == pytest.approx((1000 * 0.25 + 500 * 2.0) / 1e6, abs=1e-5)


def test_empty_testset_is_rejected(stores, settings):
    with pytest.raises(ValueError, match="empty"):
        run_eval({}, stores=stores, testset=[], settings=settings)


def test_config_validation():
    with pytest.raises(ValueError):
        EvalConfig(answerer="agent", groups=["retrieval"], modes=[])  # no modes
    with pytest.raises(ValueError, match="agent"):
        EvalConfig(groups=["retrieval", "tools"])  # tools need the agent answerer
    with pytest.raises(ValueError, match="agent"):
        EvalConfig(answerer="none", groups=["tools"])
    assert EvalConfig(answerer="agent", groups=["retrieval", "ragas", "tools"]).answerer == "agent"


def test_agent_answer_cost_prices_each_models_tokens_at_its_own_price(stores, settings, tmp_data_dir):
    """The turn's direct calls (query translation, follow-ups) ran on a pricier model than the agent: each model's
    tokens are priced at its own price, and counted once."""
    from fakes import counted_llm, make_env, tool_msg
    from langchain_core.callbacks import UsageMetadataCallbackHandler
    from langchain_core.messages import AIMessage

    from core.llm.registry import cost

    handler = UsageMetadataCallbackHandler()
    llm = counted_llm(tool_msg(("FollowUps", {"questions": ["Who owns it?"]}), usage={"input_tokens": 1_000_000, "output_tokens": 0}),
                      use="eval_answer", model_id="anthropic/claude-haiku-4.5").model_copy(update={"callbacks": [handler]})
    env, *_ = make_env(tmp_data_dir, [tool_msg(("search_knowledge_base", {"query": "checkout"})), AIMessage(content="Use it.")],
                       llm=llm)
    run = run_eval(EvalConfig(answerer="agent", groups=["retrieval"]), "t", stores=stores, testset=ITEMS[:1],
                   store=EvalRunStore(tmp_data_dir / "e.sqlite", tmp_data_dir / "runs"), settings=settings,
                   runtime=env["runtime"])
    agent_part = cost(get_settings().chat_model, 20, 10)  # the scripted agent answers as the chat use's model
    assert run["summary"]["cost_usd"] == pytest.approx(agent_part + llm.main.calls * 1.00, abs=1e-5)
    assert llm.main.calls >= 1 and handler.usage_metadata == {}


def test_tool_facts_carry_what_chunks_do_not():
    from core.eval.runner import tool_facts

    owner = tool_facts("who_owns", {"api_or_topic": "POST /v2/checkout"},
                       {"ok": True, "teams": [{"team": "Storefront", "evidence": [
                           {"id": "c1", "source": "checkout-flow.md", "snippet": "long passage text", "score": 1.0}]}]})
    assert "Storefront" in owner and "checkout-flow.md" in owner and "long passage text" not in owner
    miss = tool_facts("find_api", {"method_or_path": "DELETE /x"}, {"ok": True, "found": False, "results": []})
    assert "no documentation for this endpoint" in miss
    weak = tool_facts("search_knowledge_base", {"query": "q"}, {"ok": True, "results": [], "no_good_match": True})
    assert "no good match" in weak


def test_agent_tool_facts_do_not_reach_precision_and_recall(stores, settings, monkeypatch, tmp_data_dir):
    from core.eval import runner

    def fake_agent(item, row, run_id, call, meter):
        row["answer"] = "Owner: Storefront"
        row["_facts"] = ["Tool result of who_owns(): Storefront"]
        return simple_rag.retrieve_contexts(item.question, ["hybrid"], 2, None, stores, settings)

    monkeypatch.setattr(runner, "_answer_with_agent", fake_agent)
    seen = {}

    async def spy(name, inp):
        seen[name] = (list(inp.contexts), list(inp.tool_facts))
        return 0.5

    run = run_eval(EvalConfig(answerer="agent", groups=["retrieval", "ragas"]), "t", stores=stores, testset=ITEMS[:1],
                   store=EvalRunStore(tmp_data_dir / "e.sqlite", tmp_data_dir / "runs"), settings=settings,
                   scorer=spy, runtime=AgentRuntime(agent=None))
    row = run["rows"][0]
    assert row["tool_facts"] == ["Tool result of who_owns(): Storefront"]
    assert row["retrieved"] and "tool_facts" not in row["retrieved"][0]
    assert all("Tool result" not in c for c in seen["context_precision"][0])
    assert seen["context_precision"][1] == ["Tool result of who_owns(): Storefront"]  # carried, but not used as context


def test_agent_without_crag_turns_corrective_rag_off(stores, settings, monkeypatch, tmp_data_dir):
    from core.eval import runner

    seen = []

    def fake_agent(item, row, run_id, call, meter):
        seen.append(call.settings)
        row["answer"] = "a"
        return []

    monkeypatch.setattr(runner, "_answer_with_agent", fake_agent)
    store = EvalRunStore(tmp_data_dir / "e.sqlite", tmp_data_dir / "runs")
    off = run_eval(EvalConfig(answerer="agent", crag=False, groups=["retrieval"]), "off", stores=stores, testset=ITEMS[:1],
                   store=store, settings=settings, runtime=AgentRuntime(agent=None))
    assert seen[0].crag_drop_weak is False and seen[0].answer_max_attempts == 1
    assert off["config"]["crag"] is False
    on = run_eval(EvalConfig(answerer="agent", groups=["retrieval"]), "on", stores=stores, testset=ITEMS[:1],
                  store=store, settings=settings, runtime=AgentRuntime(agent=None))
    assert seen[1] is None and on["config"]["crag"] is True  # the profile's own CRAG settings apply
    plain = run_eval(EvalConfig(answerer="none", groups=["retrieval"]), "none", stores=stores, testset=ITEMS[:1],
                     store=store, settings=settings)
    assert plain["config"]["crag"] is None


def test_run_models_override_the_defaults_and_are_recorded(stores, settings, tmp_data_dir):
    store = EvalRunStore(tmp_data_dir / "e.sqlite", tmp_data_dir / "runs")
    cfg = EvalConfig(answerer="none", groups=["retrieval", "ragas"], judge_model="openai/gpt-4.1-mini", judge_effort="high")
    run = run_eval(cfg, "m", stores=stores, testset=ITEMS[:1], store=store, settings=settings, scorer=fake_scorer)
    assert run["config"]["judge_model"] == "openai/gpt-4.1-mini" and run["config"]["judge_effort"] == "high"
    assert run["config"]["judge_backup"] == settings.llm_eval_judge_backup


def test_a_chosen_model_equal_to_the_default_backup_gets_another_backup(settings):
    from core.eval.runner import _with_run_models

    out = _with_run_models(settings, EvalConfig(answerer="none", answer_model=settings.llm_eval_answer_backup))
    assert out.llm_eval_answer_model == settings.llm_eval_answer_backup
    assert out.llm_eval_answer_backup != out.llm_eval_answer_model


def test_bad_run_models_are_rejected():
    with pytest.raises(ValueError):
        EvalConfig(answer_model="not/a-model")
    with pytest.raises(ValueError):
        EvalConfig(answer_model="openai/gpt-5-mini", answer_backup="openai/gpt-5-mini")
    with pytest.raises(ValueError):
        EvalConfig(judge_effort="extreme")


def test_judge_mode_picks_the_scorer_and_is_recorded(stores, settings, tmp_data_dir, monkeypatch):
    from langchain_core.embeddings import DeterministicFakeEmbedding

    from core.eval import runner

    made = []
    monkeypatch.setattr(runner, "single_call_scorer", lambda llm, emb, names=None: made.append("single") or fake_scorer)
    monkeypatch.setattr(runner, "ragas_scorer", lambda llm, emb: made.append("ragas") or fake_scorer)
    modes = {}
    for mode in (None, "ragas"):
        cfg = EvalConfig(answerer="none", groups=["ragas"], **({"judge_mode": mode} if mode else {}))
        modes[mode] = run_eval(cfg, "m", stores=stores, testset=ITEMS[:1], settings=settings, judge_llm=object(),
                               embeddings=DeterministicFakeEmbedding(size=4))
    assert made == ["single", "ragas"]
    assert modes[None]["config"]["judge_mode"] == "single" and modes["ragas"]["config"]["judge_mode"] == "ragas"
    plain = run_eval(EvalConfig(answerer="none", groups=["retrieval"]), "p", stores=stores, testset=ITEMS[:1], settings=settings)
    assert plain["config"]["judge_mode"] is None


def test_ragas_metrics_validation():
    assert EvalConfig().ragas_metrics is None
    c = EvalConfig(ragas_metrics=["context_recall", "faithfulness", "faithfulness"])
    assert c.ragas_metrics == ["faithfulness", "context_recall"]  # deduped, canonical order
    with pytest.raises(ValueError):
        EvalConfig(ragas_metrics=[])
    with pytest.raises(ValueError):
        EvalConfig(ragas_metrics=["bleu"])


def test_runner_scores_and_stores_only_the_chosen_ragas_metrics(stores, settings):
    asked = []

    async def scorer(name, inp):
        asked.append(name)
        return await fake_scorer(name, inp)

    run = run_eval({"answerer": "none", "groups": ["retrieval", "ragas"], "ragas_metrics": ["context_recall", "context_precision"]},
                   stores=stores, testset=ITEMS, settings=settings, scorer=scorer)
    assert set(asked) == {"context_precision", "context_recall"}
    m = run["rows"][0]["metrics"]
    assert "faithfulness" not in m and "answer_relevancy" not in m
    assert m["context_precision"] == 0.5 and m["context_recall"] == 0.4
    assert set(run["summary"]["ragas"]) == {"context_precision", "context_recall"}
    assert run["config"]["ragas_metrics"] == ["context_precision", "context_recall"]
    full = run_eval({"answerer": "none", "groups": ["ragas"]}, stores=stores, testset=ITEMS, settings=settings, scorer=fake_scorer)
    assert full["config"]["ragas_metrics"] is None and set(full["summary"]["ragas"]) == set(rm_names())
    ignored = run_eval({"answerer": "none", "groups": ["retrieval"], "ragas_metrics": ["faithfulness"]},
                       stores=stores, testset=ITEMS, settings=settings)
    assert ignored["config"]["ragas_metrics"] is None and "ragas" not in ignored["summary"]


def rm_names():
    from core.eval.ragas_metrics import METRICS

    return METRICS


def test_single_judge_scorer_receives_the_chosen_names(stores, settings, monkeypatch):
    from langchain_core.embeddings import DeterministicFakeEmbedding as Fake

    from core.eval import runner

    seen = []
    monkeypatch.setattr(runner, "single_call_scorer", lambda llm, emb, names=None: seen.append(names) or fake_scorer)
    run_eval({"answerer": "none", "groups": ["ragas"], "ragas_metrics": ["faithfulness"]}, stores=stores,
             testset=ITEMS[:1], settings=settings, judge_llm=object(), embeddings=Fake(size=4))
    assert seen == [("faithfulness",)]


class _CountingChat(FakeListChatModel):
    calls: int = 0

    def _call(self, *args, **kwargs):
        self.calls += 1
        return super()._call(*args, **kwargs)


def _simple_rag_run(stores, settings, ragas_metrics):
    chat = _CountingChat(responses=["Use POST /v2/checkout [api.json, p0]"])
    cfg = {"groups": ["ragas"], "modes": ["hybrid"]}
    if ragas_metrics is not None:
        cfg["ragas_metrics"] = ragas_metrics
    run = run_eval(cfg, stores=stores, testset=ITEMS, settings=settings, chat_llm=chat, scorer=fake_scorer)
    return run, chat


def test_context_only_metrics_skip_the_answer(stores, settings):
    run, chat = _simple_rag_run(stores, settings, ["context_precision", "context_recall"])
    assert chat.calls == 0
    assert all(r["answer"] is None for r in run["rows"])
    assert run["rows"][0]["metrics"]["context_precision"] == 0.5 and run["rows"][0]["metrics"]["context_recall"] == 0.4
    assert run["config"]["chat_model"] is None


@pytest.mark.parametrize("chosen", [["context_recall", "faithfulness"], ["answer_relevancy"], None])
def test_answer_metrics_still_generate_the_answer(stores, settings, chosen):
    run, chat = _simple_rag_run(stores, settings, chosen)
    assert chat.calls == len(ITEMS)
    assert all(r["answer"] for r in run["rows"])
    assert run["config"]["chat_model"] == "chat-x"


def test_default_run_label_is_model_and_answerer():
    from core.eval.runner import default_run_label
    assert default_run_label("simple_rag", "openai/gpt-5-mini") == "gpt-5-mini · simple_rag"
    assert default_run_label("simple_rag", None) == "simple_rag"


def test_eval_config_accepts_the_jev_selector_as_a_model():
    cfg = EvalConfig(answer_model="jev", answer_backup="anthropic/claude-haiku-5.5", judge_model="jev")
    assert cfg.answer_model == "jev" and cfg.judge_model == "jev"


# ---- optional generation metrics: semantic_similarity, factual_correctness ----

async def _optional_scorer(name, inp):
    return {"semantic_similarity": 0.9, "factual_correctness": 0.5}[name]


def test_optional_metrics_validate_in_canonical_order_and_are_not_the_default():
    c = EvalConfig(ragas_metrics=["factual_correctness", "faithfulness", "semantic_similarity", "faithfulness"])
    assert c.ragas_metrics == ["faithfulness", "semantic_similarity", "factual_correctness"]
    assert EvalConfig().ragas_metrics is None


def test_optional_metrics_generate_the_answer_and_are_stored(stores, settings):
    chat = _CountingChat(responses=["Use POST /v2/checkout [api.json, p0]"])
    run = run_eval({"groups": ["ragas"], "modes": ["hybrid"], "ragas_metrics": ["semantic_similarity", "factual_correctness"]},
                   stores=stores, testset=ITEMS, settings=settings, chat_llm=chat, scorer=_optional_scorer)
    assert chat.calls == len(ITEMS) and all(r["answer"] for r in run["rows"])
    assert run["rows"][0]["metrics"] == {"semantic_similarity": 0.9, "factual_correctness": 0.5}
    assert run["summary"]["ragas"] == {"semantic_similarity": 0.9, "factual_correctness": 0.5}
    assert run["summary"]["status"] == {"semantic_similarity": "good", "factual_correctness": "warn"}
    assert run["config"]["ragas_metrics"] == ["semantic_similarity", "factual_correctness"]


def test_optional_metric_is_null_for_a_question_without_a_reference(stores, settings):
    items = [ITEMS[0], TestItem(id="q3", question="rate limits per minute", expected_apis=[], reference="")]
    calls = []

    async def scorer(name, inp):
        calls.append((name, inp.question))
        return 0.8

    run = run_eval({"groups": ["ragas"], "modes": ["hybrid"], "ragas_metrics": ["semantic_similarity"]}, stores=stores,
                   testset=items, settings=settings, chat_llm=_chat(), scorer=scorer)
    by = {r["question_id"]: r["metrics"]["semantic_similarity"] for r in run["rows"]}
    assert by == {"q1": 0.8, "q3": None} and calls == [("semantic_similarity", items[0].question)]
    assert run["summary"]["ragas"]["semantic_similarity"] == 0.8  # mean over the questions that had a reference


def test_lines_written_while_a_run_answers_carry_the_run(stores, settings, tmp_data_dir, monkeypatch):
    from core.logs import reset_loggers
    from core.logs.reader import read_entries
    from core.logs.run_context import run_context

    monkeypatch.setenv("LOGS_DIR", str(tmp_data_dir / "logs"))
    reset_loggers()
    store = EvalRunStore(tmp_data_dir / "eval.sqlite", tmp_data_dir / "runs")
    try:
        with run_context("run-e", "New Run", "console"):
            run_eval({"modes": ["hybrid"], "k": 3}, "base", stores=stores, testset=ITEMS, store=store, settings=settings,
                     chat_llm=_chat(), scorer=fake_scorer, workers=2)
        entries = read_entries("retrieval", logs_dir=tmp_data_dir / "logs")["entries"]
    finally:
        reset_loggers()
    assert entries and all(e["fields"].get("run_id") == "run-e" for e in entries)


def test_run_meter_stops_at_the_cost_cap_and_reports_progress():
    from core.eval.runner import RunMeter
    from core.llm.registry import cost

    model = "openai/gpt-5-mini"
    one = cost(model, 1_000_000, 0, model)
    ticks = []
    meter = RunMeter(3, model, "judge-x", max_cost_usd=one * 1.5, report=lambda d, t: ticks.append((d, t)))
    meter.add(model, 1_000_000, 0)
    meter.check_cap()
    meter.tick()
    assert meter.stopped is None and ticks == [(1, 3)]
    meter.add(model, 1_000_000, 0)
    meter.check_cap()
    reason = f"cost cap ${one * 1.5:.2f} exceeded (about ${2 * one:.3f} spent)"
    assert meter.stopped == reason
    meter.add(model, 1_000_000, 0)
    meter.check_cap()
    meter.tick()
    assert meter.stopped == reason and ticks == [(1, 3), (2, 3)] and meter.done == 2  # the first reason stays
    assert meter.tokens() == {"input": 3_000_000, "output": 0} and meter.spent() == pytest.approx(3 * one)


def test_run_meter_counts_the_handlers_and_never_stops_without_a_cap():
    from core.eval.runner import RunMeter
    from core.llm.registry import cost

    meter = RunMeter(1, "openai/gpt-5-mini", "openai/gpt-4.1-mini")
    meter.judge.usage_metadata = {"openai/gpt-4.1-mini": {"input_tokens": 1000, "output_tokens": 10}}
    meter.translate.usage_metadata = {"openai/gpt-5-mini": {"input_tokens": 200, "output_tokens": 20}}
    meter.add(None, 5, 5)  # unknown model: priced as the answer model
    meter.check_cap()
    assert meter.stopped is None and meter.tokens() == {"input": 1205, "output": 35}
    assert meter.spent() == pytest.approx(cost("openai/gpt-4.1-mini", 1000, 10, "x") + cost("openai/gpt-5-mini", 205, 25, "x"))


def test_plan_records_only_the_parts_the_run_uses(settings):
    from core.eval.runner import plan_run

    plan = plan_run({"answerer": "none", "groups": ["retrieval"]}, settings, ITEMS)
    assert not plan.answers and plan.steps == 2 and plan.metric_names() == ["hit_at_k", "recall_at_k", "mrr"]
    rec = plan.config_record()
    assert rec["chat_model"] is None and rec["judge_model"] is None and rec["crag"] is None and rec["k"] == settings.retrieval_k
    plan = plan_run({"groups": ["ragas"], "ragas_metrics": ["faithfulness"]}, settings, ITEMS)
    assert plan.generate and plan.steps == 4 and plan.config_record()["ragas_metrics"] == ["faithfulness"]
    assert plan.config_record()["chat_model"] == "chat-x" and plan.config_record()["judge_model"] == "judge-x"


def test_agent_run_builds_the_eval_runtime_and_counts_its_translator(stores, settings, monkeypatch):
    from langgraph.checkpoint.memory import InMemorySaver

    from core.eval import runner

    built, seen = {}, []

    def fake_build(use, s, *, checkpointer, llm_callbacks=None, keyword=None, records=None):
        built.update(use=use, settings=s, checkpointer=checkpointer, callbacks=llm_callbacks)
        return AgentRuntime(agent=None)

    def fake_agent(item, row, run_id, call, meter):
        seen.append((call, meter))
        row["answer"] = "a"
        return []

    monkeypatch.setattr(runner, "build_runtime", fake_build)
    monkeypatch.setattr(runner, "_answer_with_agent", fake_agent)
    run = run_eval(EvalConfig(answerer="agent", groups=["retrieval"]), "t", stores=stores, testset=ITEMS[:1], settings=settings)
    call, meter = seen[0]
    assert built["use"] == "eval_answer" and built["checkpointer"] is InMemorySaver
    assert built["callbacks"] == [meter.translate]  # the translator's tokens reach the run's cost
    assert call.settings is built["settings"] and call.settings.llm_eval_answer_model == "chat-x"
    assert call.profile_id == run["config"]["profile"]["id"]


def test_cost_cap_stops_the_judge_phase_across_rows(stores, settings, monkeypatch):
    from core.eval import runner
    from core.llm.registry import cost

    metered = []

    class Meter(runner.RunMeter):
        def __init__(self, *a, **k):
            super().__init__(*a, **k)
            metered.append(self)

    monkeypatch.setattr(runner, "RunMeter", Meter)
    judge, calls = "judge-x", []
    one = cost(judge, 1_000_000, 0, judge)

    async def pricey(name, inp):
        calls.append(name)
        u = metered[0].judge.usage_metadata.setdefault(judge, {"input_tokens": 0, "output_tokens": 0})
        u["input_tokens"] += 1_000_000
        return 0.5

    items = [ITEMS[0].model_copy(update={"id": f"q{i}"}) for i in range(8)]
    run = run_eval({}, stores=stores, testset=items, settings=settings, chat_llm=_chat(), scorer=pricey,
                   max_cost_usd=one * 2.5, workers=1)
    assert run["status"] == "failed" and "cost cap" in run["error"]
    assert 3 <= len(calls) < 8 * 4  # judge calls stop soon after the cap, not after every row
    skipped = [r for r in run["rows"] if any("skipped" in (n or "") for n in r["judge_notes"].values())]
    assert skipped and skipped[-1]["metrics"]["faithfulness"] is None


def test_row_errors_carry_no_absolute_paths(stores, settings):
    class Boom(FakeListChatModel):
        def _call(self, *a, **k):
            raise OSError("cannot open /Users/someone/secret/notes.md")

    run = run_eval({}, stores=stores, testset=ITEMS[:1], settings=settings, chat_llm=Boom(responses=["x"]), scorer=fake_scorer)
    assert "/Users/someone" not in run["rows"][0]["error"] and "notes.md" in run["rows"][0]["error"]


def test_meter_survives_models_added_while_it_counts():
    from core.eval.runner import RunMeter

    meter = RunMeter(1, "openai/gpt-5-mini", "openai/gpt-4.1-mini", max_cost_usd=100.0)

    class Growing(dict):
        def items(self):
            self["late-model"] = {"input_tokens": 1, "output_tokens": 1}  # a worker adds a model mid-iteration
            return super().items()

    meter.judge.usage_metadata = Growing({"openai/gpt-4.1-mini": {"input_tokens": 10, "output_tokens": 1}})
    meter.check_cap()  # must not raise "dictionary changed size during iteration"
    assert meter.stopped is None


def _event(kind, **data):
    from types import SimpleNamespace

    return SimpleNamespace(type=kind, data=SimpleNamespace(**data))


def test_a_stop_ends_an_answering_agent_turn_at_its_next_event(monkeypatch):
    from core.agent import chat as chat_module
    from core.eval import runner

    pulled = []

    def fake_chat(*a, **k):
        for i in range(10):
            pulled.append(i)
            if i == 2:
                meter.cancel()  # another row pushed the spend past the cap while this turn runs
            yield _event("token", text="x")

    monkeypatch.setattr(chat_module, "chat", fake_chat)
    meter = runner.RunMeter(1, "a", "b")
    row = {"tools": {"called": []}, "error": None}
    call = runner.AgentCall(AgentRuntime(agent=None), None, "p")
    runner._answer_with_agent(ITEMS[0], row, "r", call, meter)
    assert len(pulled) <= 3
    assert row["error"] and row["error"].startswith("skipped")


def test_cancel_stops_a_reserved_run_and_fails_it(stores, settings):
    from core.eval import runner

    calls = []

    class Cancelling(FakeListChatModel):
        def invoke(self, *a, **k):
            calls.append(1)
            runner.cancel_run("run-cancel")
            return super().invoke(*a, **k)

    scored = []

    async def scorer(name, inp):
        scored.append(name)
        return 0.5

    runner.reserve_run("run-cancel")
    try:
        run = run_eval({}, stores=stores, testset=ITEMS + [ITEMS[0].model_copy(update={"id": "q3"})], settings=settings,
                       chat_llm=Cancelling(responses=["x"]), scorer=scorer, workers=1, run_id="run-cancel")
    finally:
        runner._release("run-cancel")
    assert run["status"] == "failed" and run["error"] == runner.CANCELLED
    assert len(calls) == 1 and not scored
    assert [bool(r["error"]) for r in run["rows"]] == [False, True, True]


def test_cancel_before_the_run_has_a_meter_still_applies(stores, settings):
    from core.eval import runner

    runner.reserve_run("run-early")
    assert runner.cancel_run("run-early")
    try:
        run = run_eval({}, stores=stores, testset=ITEMS, settings=settings, chat_llm=_chat(), scorer=fake_scorer,
                       run_id="run-early")
    finally:
        runner._release("run-early")
    assert run["status"] == "failed" and all(r["error"] for r in run["rows"])
    assert not runner.cancel_run("run-early")  # released: nothing active any more


def test_concurrent_runs_are_limited():
    from core.eval import runner

    runner.reserve_run("r-a", 2)
    runner.reserve_run("r-b", 2)
    try:
        with pytest.raises(runner.RunLimitError):
            runner.reserve_run("r-c", 2)
    finally:
        runner._release("r-a")
        runner._release("r-b")
    runner.reserve_run("r-c", 2)
    runner._release("r-c")


def test_a_run_whose_judge_failed_on_every_row_is_failed(stores, settings):
    async def broken(name, inp):
        raise RuntimeError("401 invalid api key")

    run = run_eval({}, stores=stores, testset=ITEMS, settings=settings, chat_llm=_chat(), scorer=broken)
    assert run["status"] == "failed"
    assert "every judge call failed" in run["error"] and "401" in run["error"]
    assert all(r["error"] is None for r in run["rows"])  # the answers themselves are kept


def test_a_judge_that_scored_some_rows_keeps_the_run_done(stores, settings):
    async def flaky(name, inp):
        if "rate" in inp.question:
            raise RuntimeError("boom")
        return 0.7

    run = run_eval({}, stores=stores, testset=ITEMS, settings=settings, chat_llm=_chat(), scorer=flaky)
    assert run["status"] == "done" and run["error"] is None
