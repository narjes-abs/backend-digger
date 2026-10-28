"""Evaluation and the structured answer: per-question answer check, run summary rates, answer_format, compare."""

import dataclasses

import pytest
from fakes import TranslatorLLM, make_env, tool_msg
from langchain_core.documents import Document
from langchain_core.embeddings import DeterministicFakeEmbedding

from core.config import get_settings
from core.eval.compare import compare
from core.eval.run_store import EvalRunStore
from core.eval.runner import answer_check_summary, run_eval
from core.eval.testset import TestItem
from core.retrieval import Stores
from core.storage import ChromaVectorStore, SQLiteKeywordStore

GOOD = {"kind": "search", "headline": "Checkout uses one API.",
        "items": [{"label": "Pay for the cart", "api_key": "POST /v2/checkout"}]}
INVENTED = {"kind": "search", "headline": "Two APIs.",
            "items": [{"label": "Pay", "api_key": "POST /v2/checkout"}, {"label": "Gift", "api_key": "POST /v2/gift-cards"}]}
ITEMS = [TestItem(id="t1", question="Which API pays for a cart at checkout?", expected_apis=["POST /v2/checkout"]),
         TestItem(id="t2", question="Which API pays for a cart in the shop?", expected_apis=["POST /v2/checkout"])]


@pytest.fixture
def stores(tmp_data_dir):
    meta = {"source": "api.json", "location": "p0", "api_key": "POST /v2/checkout"}
    vec = ChromaVectorStore(DeterministicFakeEmbedding(size=64), tmp_data_dir / "chroma", "tests_check")
    vec.upsert_documents([Document(page_content="POST /v2/checkout creates the order.", metadata=meta)], ["api:0"])
    kw = SQLiteKeywordStore(tmp_data_dir / "kw3.sqlite")
    kw.upsert(["api:0"], ["POST /v2/checkout creates the order."], [meta])
    yield Stores(vec, kw)
    kw.close()


def test_agent_run_records_the_check_per_question_and_in_the_summary(stores, tmp_data_dir):
    settings = dataclasses.replace(get_settings(), chat_model="chat-x", min_similarity=0.0)
    search = tool_msg(("search_knowledge_base", {"query": "checkout"}))
    script = [search, tool_msg(("AgentAnswer", GOOD)), search, tool_msg(("AgentAnswer", INVENTED))]
    env, *_ = make_env(tmp_data_dir, script, TranslatorLLM(answers=[GOOD]))
    store = EvalRunStore(tmp_data_dir / "eval.sqlite", tmp_data_dir / "runs")
    run = run_eval({"answerer": "agent", "groups": ["retrieval"]}, "agent", stores=stores, testset=ITEMS,
                   settings=settings, runtime=env["runtime"], workers=1, store=store)
    t1, t2 = run["rows"]
    assert t1["answer_check"] == {"status": "pass", "attempts": 1, "reasons": []}
    assert t2["answer_check"] == {"status": "retried", "attempts": 2, "reasons": ["unknown_api"]}
    assert run["summary"]["answer_check"] == {"pass_first_pct": 50.0, "retried_pct": 50.0, "partial_pct": 0.0}
    assert run["answer_format"] == "structured-v1" and run["config"]["answer_format"] == "structured-v1"
    stored = store.get(run["run_id"])
    assert stored["answer_format"] == "structured-v1" and stored["rows"][0]["answer_check"]["status"] == "pass"
    assert store.list()[0]["answer_format"] == "structured-v1"


def test_simple_rag_run_has_no_check_and_is_free_text(stores):
    run = run_eval({"answerer": "none", "groups": ["retrieval"]}, stores=stores, testset=ITEMS,
                   settings=get_settings())
    assert all(r["answer_check"] is None for r in run["rows"]) and run["summary"]["answer_check"] is None
    assert run["answer_format"] == "free-text"


def test_summary_rates_ignore_skipped_checks():
    rows = [{"answer_check": {"status": "skipped"}}, {"answer_check": {"status": "partial"}}, {"answer_check": None}, {}]
    assert answer_check_summary(rows) == {"pass_first_pct": 0.0, "retried_pct": 0.0, "partial_pct": 100.0}
    assert answer_check_summary([{"answer_check": {"status": "skipped"}}]) is None


def test_old_runs_load_as_free_text_and_compare_flags_a_format_mismatch(tmp_data_dir):
    store = EvalRunStore(tmp_data_dir / "eval.sqlite", tmp_data_dir / "runs")
    old = {"run_id": "old", "label": "", "started_at": "2026-10-01T00:00:00+00:00", "status": "done",
           "config": {"answerer": "agent"}, "rows": [], "summary": {"retrieval": {"mrr": 0.5}}}
    store.create(old)
    store.finish(old)
    loaded = store.get("old")
    assert loaded["answer_format"] == "free-text" and store.list()[0]["answer_format"] == "free-text"
    new = {**loaded, "run_id": "new", "answer_format": "structured-v1"}
    out = compare(loaded, new)
    assert out["format_mismatch"] is True and out["formats"] == {"a": "free-text", "b": "structured-v1"}
    assert out["b"]["answer_format"] == "structured-v1"
    same = compare(loaded, loaded)
    assert same["format_mismatch"] is False and same["formats"] == {"a": "free-text", "b": "free-text"}
