"""list_sources and ask_llm tools, their registration, pass-through in the CRAG helpers, and the check skip."""

import dataclasses
import importlib
from types import SimpleNamespace

import pytest
from fakes import make_env, tool_msg
from langchain_core.messages import AIMessage
from langchain_core.tools import tool

from core.agent.check import model_knowledge_only
from core.tools import ALL_TOOLS, ask_llm, list_sources
from core.tools._common import for_model, with_full_text

ask_llm_mod = importlib.import_module("core.tools.ask_llm")  # `core.tools.ask_llm` the attribute is the function
MAX_GROUPS = importlib.import_module("core.tools.list_sources").MAX_GROUPS


class FakeRecords:
    """Just enough of the record store for core.ingest.catalog.list_documents / list_sources."""

    def __init__(self, docs, runs):
        self.docs, self.runs = docs, runs

    def query(self, table, **kw):
        return {"documents": self.docs, "ingest_runs": self.runs, "ingest_errors": []}[table]


def doc(i, run, status="indexed", chunks=2):
    return {"doc_id": f"d{i}", "source": f"file{i}.md", "type": "md", "size": 1, "chunks": chunks, "status": status,
            "indexed_at": "2999-01-01T00:00:00.000Z", "error_code": None, "last_run_id": run}


# ---- list_sources -------------------------------------------------------------------------------------------------

def test_list_sources_groups_documents_by_source():
    recs = FakeRecords([doc(1, "r1"), doc(2, "r1"), doc(3, "r2", chunks=5)],
                       [{"run_id": "r1", "name": "Acme docs"}, {"run_id": "r2", "name": "Billing"}])
    out = list_sources(recs)
    assert out["ok"] and out["documents"] == 3 and out["chunks"] == 9 and "more" not in out
    by = {s["name"]: s for s in out["sources"]}
    assert by["Acme docs"] == {"name": "Acme docs", "documents": 2, "chunks": 4, "status": "indexed"}
    assert set(by["Billing"]) == {"name", "documents", "chunks", "status"}


def test_list_sources_caps_groups_and_counts_the_rest():
    n = MAX_GROUPS + 5
    recs = FakeRecords([doc(i, f"r{i}") for i in range(n)], [{"run_id": f"r{i}", "name": f"S{i}"} for i in range(n)])
    out = list_sources(recs)
    assert len(out["sources"]) == MAX_GROUPS and out["more"] == 5 and out["documents"] == n


def test_list_sources_error_goes_through_tool_call():
    out = list_sources(SimpleNamespace(query=lambda *a, **k: (_ for _ in ()).throw(RuntimeError("db down"))))
    assert out == {"ok": False, "error": "RuntimeError: db down"}


# ---- ask_llm ------------------------------------------------------------------------------------------------------

class FakeModel:
    model_name = "fake/model"

    def __init__(self, text="Paris."):
        self.text, self.seen = text, []

    def invoke(self, messages):
        self.seen.append(messages)
        return AIMessage(content=self.text)


def test_ask_llm_returns_answer_marked_as_model_knowledge():
    m = FakeModel("Paris.")
    out = ask_llm("What is the capital of France?", llm=m)
    assert out == {"ok": True, "answer": "Paris.", "source": "model knowledge"}
    assert len(m.seen) == 1 and m.seen[0][-1][1] == "What is the capital of France?"


def test_ask_llm_builds_its_model_through_the_injectable_hook(monkeypatch):
    m = FakeModel("hi")
    monkeypatch.setattr(ask_llm_mod, "build_model", lambda: m)
    assert ask_llm("hello")["answer"] == "hi"


def test_ask_llm_errors_are_results_not_exceptions(monkeypatch):
    def boom():
        raise RuntimeError("OPENROUTER_API_KEY is not set")

    monkeypatch.setattr(ask_llm_mod, "build_model", boom)
    assert ask_llm("hello") == {"ok": False, "error": "RuntimeError: OPENROUTER_API_KEY is not set"}
    assert ask_llm("   ", llm=FakeModel())["ok"] is False
    assert ask_llm("q", llm=FakeModel(""))["ok"] is False


# ---- registry and pass-through ------------------------------------------------------------------------------------

def test_registry_has_both_tools_with_schemas():
    by = {t.name: t for t in ALL_TOOLS}
    assert {"list_sources", "ask_llm"} <= set(by)
    assert list(by["list_sources"].args) == []
    assert list(by["ask_llm"].args) == ["question"]
    assert "NOT from the" in by["ask_llm"].description


@pytest.mark.parametrize("name,res", [
    ("list_sources", {"ok": True, "sources": [{"name": "A", "documents": 1, "chunks": 2, "status": "indexed"}],
                      "documents": 1, "chunks": 2}),
    ("ask_llm", {"ok": True, "answer": "Paris.", "source": "model knowledge"}),
])
def test_for_model_and_with_full_text_pass_them_through_unchanged(name, res):
    assert for_model(name, res) is res
    assert with_full_text(name, res) is res


# ---- check skip ---------------------------------------------------------------------------------------------------

def test_model_knowledge_only():
    assert model_knowledge_only(["ask_llm"]) and model_knowledge_only(["list_sources", "ask_llm"])
    assert not model_knowledge_only([]) and not model_knowledge_only(["ask_llm", "search_knowledge_base"])


@tool("ask_llm")
def stub_ask_llm(question: str) -> dict:
    """Stub."""
    return {"ok": True, "answer": "Paris.", "source": "model knowledge"}


def test_ask_llm_turn_skips_the_tool_results_check(tmp_data_dir):
    from langgraph.checkpoint.memory import InMemorySaver

    from core.agent.agent import build_agent
    from core.agent.chat import chat

    ans = {"kind": "question", "headline": "This is general knowledge, not from your documents: Paris."}
    env, model, _ = make_env(tmp_data_dir, [tool_msg(("ask_llm", {"question": "Capital of France?"})), tool_msg(("AgentAnswer", ans))])
    env["runtime"] = dataclasses.replace(env["runtime"], agent=build_agent(InMemorySaver(), tools=[stub_ask_llm], model=model))
    ev = list(chat("s-llm", "What is the capital of France?", None, **env))
    check = ev[-1].data.answer_check
    assert check.status == "skipped" and check.reasons == ["model_knowledge"] and check.attempts == 1
    answer = next(e.data for e in ev if e.type == "answer")
    assert answer.kind == "question" and "not from your documents" in answer.headline
    assert [e.data.name for e in ev if e.type == "tool_call"] == ["ask_llm"]
