"""Tool-call evaluation: pure metrics, the test set field, compare on shared questions, the agent answerer."""

import dataclasses

import pytest
from fakes import TranslatorLLM, make_env, tool_msg
from langchain_core.documents import Document
from langchain_core.embeddings import DeterministicFakeEmbedding
from langchain_core.messages import AIMessage

from core.config import get_settings
from core.eval.compare import compare, status_for
from core.eval.runner import run_eval
from core.eval.testset import TestItem, expected_tools_of, load_testset, save_testset
from core.eval.tool_metrics import score_tools, tools_summary
from core.retrieval import Stores
from core.storage import ChromaVectorStore, SQLiteKeywordStore


def call(name, **args):
    return {"name": name, "args": args}


# ---- pure metrics ------------------------------------------------------------------------------------------------

def test_selection_is_set_equality_and_not_checked_when_none():
    exp = [{"name": "find_api", "args": {}}]
    assert score_tools([call("find_api")], exp)["tool_selection"] == 1.0
    assert score_tools([call("find_api"), call("find_api")], exp) | {} == {
        "tool_selection": 1.0, "args_match": None, "over_call": 1, "no_tool": False}
    assert score_tools([call("who_owns")], exp)["tool_selection"] == 0.0
    assert score_tools([call("find_api"), call("who_owns")], exp)["tool_selection"] == 0.0  # an extra tool is a miss
    assert score_tools([call("find_api")], None) is None


def test_no_tool_case_scores_one_only_without_calls():
    assert score_tools([], [])["tool_selection"] == 1.0 and score_tools([], [])["no_tool"] is True
    r = score_tools([call("search_knowledge_base", query="x")], [])
    assert r["tool_selection"] == 0.0 and r["over_call"] == 1


def test_args_are_partial_and_lenient():
    exp = [{"name": "find_api", "args": {"method_or_path": "/v2/checkout"}}]
    assert score_tools([call("find_api", method_or_path="POST /v2/CHECKOUT")], exp)["args_match"] == 1.0
    assert score_tools([call("find_api", method_or_path="GET /v2/orders")], exp)["args_match"] == 0.0
    two = [{"name": "who_owns", "args": {"api_or_topic": "refunds"}}, {"name": "find_api", "args": {"method_or_path": "/v2/a"}}]
    got = score_tools([call("find_api", method_or_path="GET /v2/a"), call("who_owns", api_or_topic="payments")], two)
    assert got["args_match"] == 0.5 and got["tool_selection"] == 1.0
    assert score_tools([call("find_api", method_or_path="/x", extra="ignored")], [{"name": "find_api", "args": {"method_or_path": "/x"}}])["args_match"] == 1.0
    assert score_tools([call("suggest_missing_api", feature="f")], [{"name": "suggest_missing_api", "args": {"proposed_endpoint": "x"}}])["args_match"] == 0.0


def test_one_call_serves_one_expectation():
    exp = [{"name": "find_api", "args": {"method_or_path": "/v2/a"}}, {"name": "find_api", "args": {"method_or_path": "/v2/b"}}]
    assert score_tools([call("find_api", method_or_path="/v2/a")], exp)["args_match"] == 0.5


def test_summary():
    rows = [(score_tools([call("find_api", method_or_path="/v2/a")], [{"name": "find_api", "args": {"method_or_path": "/v2/a"}}]), 1),
            (score_tools([call("who_owns")], []), 1), (score_tools([], []), 0), (None, 2)]
    s = tools_summary(rows)
    assert s == {"selection_accuracy": 0.6667, "args_accuracy": 1.0, "no_tool_accuracy": 0.5, "avg_calls": 1.0}
    assert tools_summary([(None, 1)])["selection_accuracy"] is None
    assert status_for("selection_accuracy", 0.85) == "good" and status_for("selection_accuracy", 0.69) == "bad"
    assert status_for("selection_accuracy", 0.75) == "warn" and status_for("avg_calls", 2) is None


# ---- test set ---------------------------------------------------------------------------------------------------

def test_expected_tools_roundtrip_and_legacy_field(tmp_path):
    items = [{"id": "a", "question": "q", "expected_tools": [{"name": "find_api", "args": {"method_or_path": "/v2/x"}}]},
             {"id": "b", "question": "hi", "expected_tools": []},
             {"id": "c", "question": "who", "expected_tool": "who_owns"},
             {"id": "d", "question": "plain"}]
    path = tmp_path / "t.json"
    save_testset(items, path)
    a, b, c, d = load_testset(path)
    assert expected_tools_of(a) == [{"name": "find_api", "args": {"method_or_path": "/v2/x"}}]
    assert expected_tools_of(b) == [] and expected_tools_of(c) == [{"name": "who_owns", "args": {}}]
    assert expected_tools_of(d) is None
    assert d.expected_tools is None and b.expected_tools == []  # [] and null stay different


def test_starter_set_has_grounded_tool_cases():
    from core.eval.testset import STARTER_SET, validate_testset

    items = validate_testset(STARTER_SET)
    checked = [i for i in items if i.expected_tools is not None]
    no_tool = {i.question for i in checked if i.expected_tools == []}
    assert len(checked) >= 12 and {"Hello!", "Tell me a joke about APIs.", "Delete my account."} <= no_tool
    assert {t.name for i in checked for t in i.expected_tools} == {
        "search_knowledge_base", "find_api", "who_owns", "suggest_missing_api"}
    assert {t for i in checked for t in i.tags} >= {"easy", "medium", "hard", "edge"}
    assert any(len(i.expected_tools) > 1 for i in checked)  # blended intents expect several calls


# ---- compare ---------------------------------------------------------------------------------------------------

def _run(rid, rows, summary):
    return {"run_id": rid, "label": rid, "config": {}, "summary": summary, "rows": rows}


def test_compare_tools_group_and_lower_is_better():
    a = _run("a", [], {"tools": {"selection_accuracy": 0.6, "avg_calls": 3.0}})
    b = _run("b", [], {"tools": {"selection_accuracy": 0.9, "avg_calls": 1.5}})
    out = compare(a, b)
    m = {x["name"]: x for x in out["metrics"]}
    assert m["selection_accuracy"]["better"] == "b" and m["avg_calls"]["better"] == "b"  # fewer calls wins
    assert m["avg_calls"]["delta"] == -1.5


def test_compare_one_sided_tools_is_not_a_winner():
    out = compare(_run("a", [], {"retrieval": {"hit_at_k": 0.5}}),
                  _run("b", [], {"retrieval": {"hit_at_k": 0.5}, "tools": {"selection_accuracy": 0.9}}))
    t = next(x for x in out["metrics"] if x["name"] == "selection_accuracy")
    assert t["a"] is None and t["b"] == 0.9 and t["delta"] is None


def test_compare_uses_questions_both_runs_answered():
    row = lambda q, v: {"question_id": q, "metrics": {"hit_at_k": v}}
    a = _run("a", [row("q1", 1.0), row("q2", 0.0)], {"retrieval": {"hit_at_k": 0.5}})
    b = _run("b", [row("q1", 1.0), row("q2", 1.0), row("q3", 0.0), row("q4", 0.0)], {"retrieval": {"hit_at_k": 0.5}})
    out = compare(a, b)
    m = out["metrics"][0]
    assert (m["a"], m["b"]) == (0.5, 1.0) and m["better"] == "b" and "2 questions" in out["note"]
    same = compare(a, _run("c", [row("q1", 1.0), row("q2", 0.0)], {"retrieval": {"hit_at_k": 0.5}}))
    assert "note" not in same


# ---- the agent answerer ----------------------------------------------------------------------------------------

@pytest.fixture
def stores(tmp_data_dir):
    meta = {"source": "api.json", "location": "p0", "api_key": "POST /v2/checkout"}
    vec = ChromaVectorStore(DeterministicFakeEmbedding(size=64), tmp_data_dir / "chroma", "tests_agent")
    vec.upsert_documents([Document(page_content="POST /v2/checkout creates the order.", metadata=meta)], ["api:0"])
    kw = SQLiteKeywordStore(tmp_data_dir / "kw2.sqlite")
    kw.upsert(["api:0"], ["POST /v2/checkout creates the order."], [meta])
    yield Stores(vec, kw)
    kw.close()


async def fake_scorer(name, inp):
    return 0.8


ITEMS = [
    TestItem(id="t1", question="Which endpoint does checkout use? Look up POST /v2/checkout please",
             expected_apis=["POST /v2/checkout"], reference="r",
             expected_tools=[{"name": "search_knowledge_base", "args": {"query": "checkout"}}]),
    TestItem(id="t2", question="hi", expected_tools=[]),
    TestItem(id="t3", question="tell me a joke", expected_tools=[]),
    TestItem(id="t4", question="plain question about orders"),
]


def test_agent_answerer_collects_calls_answer_contexts_and_scores(stores, tmp_data_dir):
    settings = dataclasses.replace(get_settings(), llm_eval_answer_model="chat-x", llm_eval_judge_model="judge-x", min_similarity=0.0)
    script = [tool_msg(("search_knowledge_base", {"query": "checkout endpoint"})), AIMessage(content="Use POST /v2/checkout."),
              AIMessage(content="Hello, ask me about APIs."),
              tool_msg(("who_owns", {"api_or_topic": "jokes"})), AIMessage(content="No owner."),
              AIMessage(content="Orders are in the orders service.")]
    env, _model, _ = make_env(tmp_data_dir, script, TranslatorLLM())
    run = run_eval({"answerer": "agent", "groups": ["retrieval", "ragas", "tools"], "modes": ["hybrid"]}, "agent v1",
                   stores=stores, testset=ITEMS, settings=settings, scorer=fake_scorer, runtime=env["runtime"], workers=1)
    assert run["status"] == "done" and run["config"]["answerer"] == "agent" and run["config"]["chat_model"] == "chat-x"
    t1, t2, t3, t4 = run["rows"]
    assert t1["tools"]["called"] == [{"name": "search_knowledge_base", "args": {"query": "checkout endpoint"}}]
    assert t1["tools"]["expected"] == [{"name": "search_knowledge_base", "args": {"query": "checkout"}}]
    assert t1["answer"] == "Use POST /v2/checkout." and t1["error"] is None
    assert t1["metrics"]["tool_selection"] == 1.0 and t1["metrics"]["args_match"] == 1.0
    assert t1["metrics"]["faithfulness"] == 0.8 and t1["metrics"]["hit_at_k"] == 1.0  # RAGAs and retrieval work for the agent
    assert t1["retrieved"] and t1["retrieved"][0]["api_key"] == "POST /v2/checkout"
    assert t2["tools"]["called"] == [] and t2["metrics"]["tool_selection"] == 1.0 and t2["metrics"]["args_match"] is None
    assert t3["tools"]["called"][0]["name"] == "who_owns" and t3["metrics"]["tool_selection"] == 0.0
    assert t3["tools"]["over_call"] == 1
    assert t4["metrics"]["tool_selection"] is None and t4["tools"]["expected"] is None  # not checked
    s = run["summary"]["tools"]
    assert s["selection_accuracy"] == 0.6667 and s["args_accuracy"] == 1.0 and s["no_tool_accuracy"] == 0.5
    assert s["avg_calls"] == 0.5
    assert run["summary"]["status"]["selection_accuracy"] == "bad"
    assert run["summary"]["tokens"]["input"] > 0 and run["summary"]["cost_usd"] > 0


def test_agent_run_counts_translation_tokens(stores, tmp_data_dir):
    """Query translation and follow-ups run on a separate model; its tokens are added by the runner's handler."""
    settings = dataclasses.replace(get_settings(), chat_model="chat-x", min_similarity=0.0)
    env, _m, _a = make_env(tmp_data_dir, [AIMessage(content="Hello.")])
    run = run_eval({"answerer": "agent", "groups": ["tools"]}, stores=stores, testset=[ITEMS[1]], settings=settings,
                   runtime=env["runtime"], workers=1)
    assert run["summary"]["tools"]["no_tool_accuracy"] == 1.0 and "ragas" not in run["summary"]
    assert run["rows"][0]["metrics"] == {"tool_selection": 1.0, "args_match": None}
