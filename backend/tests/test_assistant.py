"""Developer assistant: project index, tools, chat events (fake model, fake embeddings; no API calls)."""

import json
from pathlib import Path

import pytest
from fakes import ScriptedChatModel, tool_msg
from fastapi.testclient import TestClient
from langchain_core.embeddings import DeterministicFakeEmbedding
from langchain_core.messages import AIMessage
from langgraph.checkpoint.memory import InMemorySaver

from api.routers.assistant import CONSOLE_MAP_PATH, FRONTEND_ROOT
from core.assistant import assistant as A
from core.assistant import console_map as CM
from core.assistant.project_index import (
    GitIgnore,
    ProjectIndex,
    collect_files,
    file_chunks,
    scrub,
)
from core.assistant.tools import make_tools
from core.config import REPO_DIR
from core.contracts.chat_events import ChatEventAdapter
from core.eval.run_store import EvalRunStore
from core.storage import ChromaVectorStore, SQLiteKeywordStore, SQLiteRecordStore


def map_path(root: Path | None) -> Path:
    """The console map file under `root` (a test repo), or the real one when no root is given."""
    return CONSOLE_MAP_PATH if root is None else root / CONSOLE_MAP_PATH.relative_to(REPO_DIR)


SECRET = "sk-test-secret-value-123"
PY = '''"""Hybrid retrieval: fuses semantic and keyword hits."""
import os


def fuse(lists, weight=0.5):
    """Reciprocal rank fusion of ranked lists."""
    BODY_MARKER = 1
    return BODY_MARKER


class Store:
    """A store."""

    def put(self, x: int) -> None:
        """Save x."""
        pass

    def _hidden(self):
        pass
'''
MAP = {"modules": [
    {"id": "evaluation", "label": "Evaluation", "route": "evaluation",
     "tabs": [{"id": "compare", "label": "Compare", "query": {"tab": "compare"},
               "targets": [{"id": "metric-faithfulness", "label": "Faithfulness", "description": "faithfulness of answers to sources"}]}]},
    {"id": "logs", "label": "Logs", "route": "logs", "tabs": []}]}


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    tmp_path = tmp_path / "repo"
    def w(rel: str, text: str) -> None:
        p = tmp_path / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")

    w("README.md", "# Project\nIntro text about the project, long enough to keep.\n")
    w("docs/a.md", f"# Title\nOverview text of the doc, home is {Path.home()}/x here.\n## Part\n```\n# not a heading\n```\nDetails of the part.\n")
    w("docs/diagrams/out.md", "# Diagram output that is skipped entirely\n")
    w("docs/secret.md", "# Ignored by gitignore file\nNever index this text please.\n")
    w("backend/core/retrieval/fusion.py", PY)
    w("backend/api/app.py", '"""App."""\n\n\ndef create_app():\n    @r.get("/health")\n    def health():\n        return 1\n')
    w("backend/.env", f"OPENROUTER_API_KEY={SECRET}\n")
    w("backend/core/.env.local", f"X={SECRET}\n")
    w("backend/tests/test_x.py", "def test_x():\n    pass\n")
    w("data/x.md", "# data folder is skipped\n")
    w("node_modules/x.md", "# deps skipped\n")
    w("frontend/src/features/dev-console/modules/logs/Logs.tsx", "/** Logs page: filters and raw viewer. */\nimport x from 'y'\nexport default function Logs() {}\n")
    w(".gitignore", "docs/secret.md\n*.log\n")
    return tmp_path


def make_index(repo: Path, tmp_data_dir: Path) -> ProjectIndex:
    emb = DeterministicFakeEmbedding(size=32)
    return ProjectIndex(repo, ChromaVectorStore(emb, tmp_data_dir / "chroma", "project_docs"),
                        SQLiteKeywordStore(tmp_data_dir / "pk.sqlite"), emb, tmp_data_dir / "manifest.json", frontend_root=FRONTEND_ROOT)


# ---- index ---------------------------------------------------------------------------------------------------------

def test_collect_files_rules(repo):
    assert collect_files(repo, FRONTEND_ROOT) == [
        "README.md", "backend/api/app.py", "backend/core/retrieval/fusion.py", "docs/a.md",
        "frontend/src/features/dev-console/modules/logs/Logs.tsx"]


def test_gitignore_subset():
    g = GitIgnore("data/db/*\n!data/db/README.md\nnode_modules/\n/top.txt\n**/gen/*.py\n")
    assert g.ignored("data/db/x.sqlite") and not g.ignored("data/db/README.md")
    assert g.ignored("a/node_modules/x.js") and g.ignored("top.txt") and not g.ignored("sub/top.txt")
    assert g.ignored("a/b/gen/x.py") and not g.ignored("a/gen/x.txt")


def test_code_is_reduced_to_signatures_and_docstrings():
    chunks = file_chunks("backend/core/retrieval/fusion.py", PY, "py")
    text = "\n".join(c.page_content for c in chunks)
    assert "def fuse(lists, weight=0.5)" in text and "Reciprocal rank fusion" in text and "Defines: fuse, Store" in text
    assert "BODY_MARKER" not in text and "_hidden" not in text and "import os" not in text
    locs = [c.metadata["location"] for c in chunks]
    assert locs == ["backend/core/retrieval/fusion.py::module", "backend/core/retrieval/fusion.py::fuse",
                    "backend/core/retrieval/fusion.py::Store", "backend/core/retrieval/fusion.py::Store.put"]
    assert all(c.metadata["source"] == "backend/core/retrieval/fusion.py" for c in chunks)


def test_decorated_nested_route_is_kept():
    text = "\n".join(c.page_content for c in file_chunks("backend/api/app.py", (
        '"""App."""\n\ndef create_app():\n    @r.get("/health")\n    def health():\n        return 1\n'), "py"))
    assert "create_app.health" in text and "@r.get('/health')" in text


def test_markdown_by_heading_ignores_fenced_hashes(repo):
    chunks = file_chunks("docs/a.md", (repo / "docs/a.md").read_text(), "md", repo)
    assert [c.metadata["location"] for c in chunks] == ["docs/a.md#Title", "docs/a.md#Part"]
    assert "# not a heading" in chunks[1].page_content


def test_paths_are_scrubbed_and_secrets_never_read(repo, tmp_data_dir):
    idx = make_index(repo, tmp_data_dir)
    idx.reindex()
    snap = idx.vector.snapshot(with_vectors=False)
    blob = "\n".join(snap["documents"] + [json.dumps(m) for m in snap["metadatas"]])
    assert str(Path.home()) not in blob and str(repo) not in blob and SECRET not in blob and "Never index" not in blob
    assert "~/x here" in blob
    assert scrub(f"{Path.home()}/a") == "~/a"


def test_reindex_is_incremental(repo, tmp_data_dir):
    idx = make_index(repo, tmp_data_dir)
    first = idx.reindex()
    assert first["added"] == 5 and first["updated"] == 0 and first["chunks"] == first["embedded_chunks"] > 0
    assert idx.vector.count() == idx.keyword.count() == first["chunks"]
    again = idx.reindex()
    assert again["embedded_chunks"] == 0 and again["unchanged"] == 5
    (repo / "docs/a.md").write_text("# Title\nChanged text of the doc, long enough to be kept as a chunk.\n")
    (repo / "README.md").unlink()
    third = idx.reindex()
    assert (third["updated"], third["removed"], third["unchanged"]) == (1, 1, 3)
    assert idx.vector.count() == idx.keyword.count() == third["chunks"]
    st = idx.status()
    assert st["indexed"] and st["files"] == 4 and st["chunks"] == third["chunks"] and st["last_indexed"]
    assert idx.reindex(force=True)["embedded_chunks"] == third["chunks"]


def test_search_finds_by_symbol(repo, tmp_data_dir):
    idx = make_index(repo, tmp_data_dir)
    idx.reindex()
    top = idx.search("reciprocal rank fusion", k=3)
    assert top[0]["location"].startswith("backend/core/retrieval/fusion.py")


# ---- console map + tools -------------------------------------------------------------------------------------------

def test_console_map_missing_is_tolerated(tmp_path):
    assert CM.load_console_map(tmp_path / "missing.json") == {}
    assert CM.load_console_map() == {}
    assert CM.find_module({}, "logs") and CM.search_map({}, "evaluation")[0]["module"] == "evaluation"


def write_map(root: Path) -> None:
    p = map_path(root)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(MAP))


@pytest.fixture
def tools(repo, tmp_data_dir):
    write_map(repo)
    idx = make_index(repo, tmp_data_dir)
    idx.reindex()
    store = EvalRunStore(tmp_data_dir / "eval.sqlite", tmp_data_dir / "runs")
    for rid, ans, faith in (("r1", "simple_rag", 0.9), ("r2", "agent", 0.5)):
        store.create({"run_id": rid, "label": rid, "started_at": f"2026-10-25T10:0{rid[1]}:00", "config": {"answerer": ans, "k": 5}})
        store.finish({"run_id": rid, "status": "done", "finished_at": "x", "config": {"answerer": ans, "k": 5},
                      "summary": {"ragas": {"faithfulness": faith}, "cost_usd": 0.1, "ms_avg": 100},
                      "rows": [{"question_id": "q1", "question": "Q?", "metrics": {"faithfulness": faith}, "error": None}]})
    records = SQLiteRecordStore(tmp_data_dir / "rec.sqlite")
    records.insert("documents", {"doc_id": "d1", "source": "a.md", "type": "md", "status": "failed", "error_code": "parse_failed"})
    return {t.name: t for t in make_tools(idx, store, records, console_map_path=map_path(repo))}


def test_all_tools_are_read_only_and_named(tools):
    assert set(tools) == {"search_project", "get_eval_run", "compare_runs", "get_log_stats", "get_ingest_status",
                          "get_profiles", "find_in_app", "navigate_to", "highlight"}


def test_data_tools(tools):
    assert tools["search_project"].invoke({"query": "fuse"})["ok"]
    run = tools["get_eval_run"].invoke({})
    assert run["ok"] and run["weakest_questions"][0]["question_id"] == "q1" and run["recent_runs"]
    assert not tools["get_eval_run"].invoke({"run_id": "nope"})["ok"]
    cmp = tools["compare_runs"].invoke({"a": "r2", "b": "r1"})
    assert cmp["ok"] and "B wins" in cmp["verdict"] and {"key": "answerer", "a": "agent", "b": "simple_rag"} in cmp["config_diff"]
    assert tools["compare_runs"].invoke({})["a"]["run_id"] == "r1"  # newest two: older one is A (started later = newer)
    assert tools["get_ingest_status"].invoke({})["failed_files"] == [{"file": "a.md", "code": "parse_failed"}]
    assert tools["get_profiles"].invoke({})["retrieval"]["default_mode"] == "hybrid"
    assert not tools["get_log_stats"].invoke({"area": "nope"})["ok"]


def test_log_stats_with_errors_and_path_scrub(tools):
    from core.logs import get_logger, log_event

    log_event(get_logger("agent"), "ERROR", "turn failed", error=f"RuntimeError: cannot open {Path.home()}/db")
    out = tools["get_log_stats"].invoke({"area": "agent"})
    assert out["ok"] and out["counts"]["ERROR"] >= 1 and out["recent_errors"]
    assert str(Path.home()) not in json.dumps(out)


def test_find_navigate_highlight(tools):
    found = tools["find_in_app"].invoke({"query": "where do I see faithfulness?"})
    top = found["matches"][0]
    assert top["target_id"] == "metric-faithfulness" and top["route"] == "/dev/evaluation?tab=compare"
    nav = tools["navigate_to"].invoke({"module": "evaluation", "tab": "compare", "params": {"a": "r1"}})
    assert nav["ui_action"] == {"action": "navigate", "route": "/dev/evaluation?tab=compare&a=r1", "label": "Evaluation > Compare"}
    assert not tools["navigate_to"].invoke({"module": "nowhere"})["ok"]
    bad_tab = tools["navigate_to"].invoke({"module": "evaluation", "tab": "zzz"})
    assert not bad_tab["ok"] and "compare" in bad_tab["tabs"]
    assert tools["highlight"].invoke({"target_id": "metric-faithfulness"})["ui_action"]["label"] == "Faithfulness"
    assert not tools["highlight"].invoke({"target_id": "ghost"})["ok"]


# ---- chat -----------------------------------------------------------------------------------------------------------

def env(tools, script):
    model = ScriptedChatModel(script=script)
    agent = A.build_assistant_agent(InMemorySaver(), list(tools.values()), model)
    return agent, model


def run(agent, message="tell me about faithfulness", page=None, voice=False, session="s1", root=None):
    events = list(A.chat(session, message, page, voice=voice, agent=agent, console_map_path=map_path(root)))
    for i, e in enumerate(events):
        ChatEventAdapter.validate_python(e.model_dump(mode="json", exclude_none=True))
        assert e.seq == i
    assert events[-1].type == "done"
    return events


def test_ui_action_comes_before_the_answer(tools):
    agent, _ = env(tools, [
        tool_msg(("navigate_to", {"module": "evaluation", "tab": "compare"})),
        tool_msg(("highlight", {"target_id": "metric-faithfulness"})),
        AIMessage(content="Opened Evaluation > Compare and highlighted Faithfulness.")])
    page = {"route": "/dev/evaluation", "module": "evaluation", "tab": "runs", "context": {"a": 1}, "targets": [{"id": "metric-faithfulness", "label": "Faithfulness"}]}
    ev = run(agent, page=page)
    kinds = [e.type for e in ev]
    assert kinds.index("tool_result") < kinds.index("ui_action") < kinds.index("token")
    actions = [e.data for e in ev if e.type == "ui_action"]
    assert [a.action for a in actions] == ["navigate", "highlight"] and actions[0].route == "/dev/evaluation?tab=compare"
    assert actions[1].target == "metric-faithfulness"
    assert len(ev[-1].data.follow_ups) == 3 and ev[-1].data.usage.input_tokens > 0


def test_page_block_is_first_and_voice_and_targets(tools):
    agent, model = env(tools, [AIMessage(content="Fine.")])
    page = A.PageContext(route="/dev/logs", module="logs", tab="agent", title="Logs", context={"errors": 3},
                         targets=["errors-card", {"id": "x", "label": "X"}])
    run(agent, "what are these errors?", page, voice=True)
    first = str(model.seen[0][1].content)
    assert first.startswith("Current page") and "module: logs" in first and '"errors":3' in first
    assert "errors-card = errors-card" in first and "x = X" in first
    assert "Voice mode" in first and first.rstrip().endswith("Question: what are these errors?")
    assert "Voice mode" not in str(ScriptedChatModel(script=[]).seen)
    assert "answer about the page first" not in first  # the page-first rule lives in the system prompt, not the turn
    assert "On this page" in A.load_system_prompt()


def test_page_snapshot_is_capped():
    block = A.page_block(A.PageContext(route="/x", context={"big": "y" * 9000}))
    assert len(block) < A.PAGE_CONTEXT_MAX_CHARS + 400 and "(cut)" in block


def test_highlight_uses_page_targets_only_when_declared(tools):
    agent, _ = env(tools, [tool_msg(("highlight", {"target_id": "page-only"})), AIMessage(content="Done.")])
    ev = run(agent, page={"route": "/dev/logs", "module": "logs", "targets": [{"id": "page-only", "label": "Only here"}]})
    assert [e.data.label for e in ev if e.type == "ui_action"] == ["Only here"]
    agent, _ = env(tools, [tool_msg(("highlight", {"target_id": "page-only"})), AIMessage(content="Could not.")])
    ev = run(agent, session="s2")
    assert "ui_action" not in [e.type for e in ev]
    assert next(e for e in ev if e.type == "tool_result").data.ok is False


def test_guard_blocks_before_agent(tools):
    agent, model = env(tools, [AIMessage(content="never")])
    ev = run(agent, "   ")
    assert [e.type for e in ev] == ["error", "done"] and model.calls == 0


def test_tool_budget_is_four_and_a_runaway_loop_still_answers(tools):
    from fakes import AnswerLLM

    llm = AnswerLLM()
    model = ScriptedChatModel(script=[tool_msg(("get_profiles", {}))])  # never stops asking (last message repeats)
    agent = A.build_assistant_agent(InMemorySaver(), list(tools.values()), model)
    ev = [e for e in A.chat("s1", "x y", None, agent=agent, llm=llm)]
    assert "error" not in [e.type for e in ev]
    assert sum(1 for e in ev if e.type == "tool_result" and e.data.ok) == 4
    assert "".join(e.data.text for e in ev if e.type == "token").startswith("Best effort answer")


def test_turn_is_logged_with_assistant_flag(tools, tmp_data_dir):
    agent, _ = env(tools, [AIMessage(content="Hello there.")])
    run(agent, "hi there")
    from core.logs import reader

    entries = reader.read_entries("agent", text="assistant turn")["entries"]
    assert entries and entries[0]["fields"].get("assistant") == "True"


def test_thread_id_and_clear_session(tools):
    assert A.thread_id("abc") == "devassist-abc" and A.thread_id("devassist-abc") == "devassist-abc"
    saver = InMemorySaver()
    model = ScriptedChatModel(script=[AIMessage(content="Fine.")])
    agent = A.build_assistant_agent(saver, list(tools.values()), model)
    run(agent, "hello")
    cfg = {"configurable": {"thread_id": "devassist-s1"}}
    assert agent.get_state(cfg).values["messages"]
    A.clear_session("s1", saver)
    assert not agent.get_state(cfg).values.get("messages")


# ---- API ------------------------------------------------------------------------------------------------------------

@pytest.fixture
def client(tools, repo, tmp_data_dir, monkeypatch):
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    from api.app import create_app

    with TestClient(create_app(), raise_server_exceptions=False) as c:
        saver = InMemorySaver()
        agent = A.build_assistant_agent(saver, list(tools.values()), ScriptedChatModel(script=[
            tool_msg(("navigate_to", {"module": "logs"})), AIMessage(content="Opened Logs.")]))
        c.app.state.assistant_kwargs = {"agent": agent}
        c.app.state.assistant_checkpointer = saver
        c.app.state.assistant_index = make_index(repo, tmp_data_dir)
        yield c


def test_api_chat_status_reindex_clear(client):
    counts = client.post("/assistant/reindex").json()
    assert counts["files"] == 5 and counts["embedded_chunks"] == 0 and counts["unchanged"] == 5  # the fixture indexed it
    assert client.get("/assistant/status").json()["chunks"] == counts["chunks"]
    r = client.post("/assistant/chat", json={"session_id": "w1", "message": "open the logs", "voice": True,
                                              "page": {"route": "/dev/overview", "module": "overview", "context": {}}})
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
    ev = [ChatEventAdapter.validate_python(json.loads(b[6:])) for b in r.text.split("\n\n")[:-1]]
    kinds = [e.type for e in ev]
    assert kinds.index("ui_action") < kinds.index("token") and kinds[-1] == "done"
    assert client.delete("/assistant/sessions/w1").json() == {"cleared": "devassist-w1"}
    assert client.post("/assistant/chat", json={"session_id": "w1"}).status_code == 422


# ---- deterministic find / navigate / highlight ------------------------------------------------------------------------

FIND_MAP = {"modules": [
    {"module": "overview", "label": "Overview", "route": "/dev/overview", "tabs": [],
     "targets": [{"id": "kpi-chunks", "label": "Chunks KPI", "description": "indexed chunks"}]},
    {"module": "vectors", "label": "Vectors", "route": "/dev/vectors", "tabs": [],
     "targets": [{"id": "vectors-kpi-chunks", "label": "Chunks KPI", "description": "indexed chunks"}]},
    {"module": "evaluation", "label": "Evaluation", "route": "/dev/evaluation",
     "tabs": [{"id": "runs", "label": "Runs", "query": {"tab": "runs"}, "route": "/dev/evaluation?tab=runs",
               "targets": [{"id": "eval-tile-faithfulness", "label": "faithfulness tile", "description": "run detail",
                            "params": {"tab": "runs", "run": "latest"}}]},
              {"id": "compare", "label": "Compare", "query": {"tab": "compare"}, "route": "/dev/evaluation?tab=compare",
               "targets": [{"id": "eval-metric-faithfulness", "label": "faithfulness row", "description": "compare table"}]}],
     "targets": []},
    {"module": "logs", "label": "Logs", "route": "/dev/logs", "tabs": [],
     "targets": [{"id": "logs-area-agent", "label": "agent area card", "description": "errors and warnings of the agent"}]}]}


@pytest.fixture
def find_tools(tools, repo):
    map_path(repo).write_text(json.dumps(FIND_MAP))
    return tools


def actions_of(ev):
    return [(e.data.action, e.data.route or e.data.target) for e in ev if e.type == "ui_action"]


def test_real_console_map_is_read_with_targets():
    cmap = CM.load_console_map(CONSOLE_MAP_PATH)
    assert len(CM.all_targets(cmap)) > 50
    top = CM.search_map(cmap, "where do I see faithfulness?")[0]
    assert top["target_id"] in {"eval-tile-faithfulness", "eval-metric-faithfulness"}


def test_text_only_model_still_navigates_then_highlights_before_the_answer(find_tools, repo):
    agent, _ = env(find_tools, [AIMessage(content="Opened Evaluation > Runs and highlighted the faithfulness tile.")])
    page = {"route": "/dev/overview", "module": "overview", "tab": None}
    ev = run(agent, "where do I see faithfulness?", page, root=repo)
    kinds = [e.type for e in ev]
    assert actions_of(ev) == [("navigate", "/dev/evaluation?tab=runs&run=latest"), ("highlight", "eval-tile-faithfulness")]
    assert kinds.index("ui_action") < kinds.index("token")


def test_target_params_are_in_the_route_and_decide_whether_it_is_on_page(find_tools, repo):
    cmap = CM.load_console_map(map_path(repo))
    tile = next(t for t in CM.all_targets(cmap) if t["id"] == "eval-tile-faithfulness")
    assert tile["route"] == "/dev/evaluation?tab=runs&run=latest" and tile["params"] == {"tab": "runs", "run": "latest"}
    match = {"module": "evaluation", "tab": "runs", "params": tile["params"]}
    assert not CM.on_page(match, "evaluation", "runs", "/dev/evaluation?tab=runs")
    assert CM.on_page(match, "evaluation", "runs", "/dev/evaluation?tab=runs&run=r1")
    # on the runs tab without an opened run: navigate (to open the latest one) and then highlight
    agent, _ = env(find_tools, [AIMessage(content="Opening Evaluation > Runs.")])
    page = {"route": "/dev/evaluation?tab=runs", "module": "evaluation", "tab": "runs"}
    assert actions_of(run(agent, "where do I see faithfulness?", page, root=repo)) == [
        ("navigate", "/dev/evaluation?tab=runs&run=latest"), ("highlight", "eval-tile-faithfulness")]


def test_note_to_the_model_does_not_claim_a_highlight(find_tools, repo):
    matches = CM.search_map(CM.load_console_map(map_path(repo)), "where do I see faithfulness?")
    page = A.PageContext(route="/dev/overview", module="overview")
    _, note = A._find_actions(A._Turn("s1"), matches, page)
    assert "Opening Evaluation > Runs (latest run) to show faithfulness tile" in note
    assert "already taken" not in note and "Never say" in note


def test_same_page_match_only_highlights(find_tools, repo):
    agent, _ = env(find_tools, [AIMessage(content="Highlighted.")])
    page = {"route": "/dev/evaluation", "module": "evaluation", "tab": "compare"}
    assert actions_of(run(agent, "show me faithfulness", page, root=repo)) == [("highlight", "eval-metric-faithfulness")]


def test_ambiguous_match_emits_nothing_and_lists_options(find_tools, repo):
    agent, _ = env(find_tools, [AIMessage(content="Options: /dev/overview, /dev/vectors")])
    ev = run(agent, "where do I find the chunks KPI?", {"route": "/dev/logs", "module": "logs", "tab": None}, root=repo)
    assert actions_of(ev) == []


def test_model_find_in_app_triggers_the_action_without_a_find_phrase(find_tools, repo):
    agent, _ = env(find_tools, [tool_msg(("find_in_app", {"query": "agent errors"})), AIMessage(content="Shown.")])
    ev = run(agent, "agent errors please", {"route": "/dev/evaluation", "module": "evaluation", "tab": "runs"}, root=repo)
    kinds = [e.type for e in ev]
    assert actions_of(ev) == [("navigate", "/dev/logs"), ("highlight", "logs-area-agent")]
    assert kinds.index("ui_action") < kinds.index("token")


def test_no_duplicate_when_model_also_navigates(find_tools, repo):
    agent, _ = env(find_tools, [tool_msg(("navigate_to", {"module": "logs"})), AIMessage(content="Done.")])
    ev = run(agent, "show me the agent errors", {"route": "/dev/evaluation", "module": "evaluation", "tab": "runs"}, root=repo)
    assert actions_of(ev) == [("navigate", "/dev/logs"), ("highlight", "logs-area-agent")]


def test_non_find_question_does_not_act(find_tools):
    agent, _ = env(find_tools, [AIMessage(content="It measures quality.")])
    assert actions_of(run(agent, "what does faithfulness mean?", None)) == []
