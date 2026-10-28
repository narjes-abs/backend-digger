"""Profiles: schema, store, resolve_settings, diff, re-index flag, and how search / eval / the API use them."""

import time

import pytest
from fastapi.testclient import TestClient
from langchain_core.documents import Document
from langchain_core.embeddings import DeterministicFakeEmbedding

from core.config import get_settings
from core.profiles import (
    ProfileNotFound,
    ProfileStore,
    diff_values,
    resolve_settings,
    use_profile,
)
from core.profiles import schema as S
from core.storage import ChromaVectorStore, SQLiteKeywordStore

CHUNK = "POST /v2/checkout\nsummary: Pay for the cart and create the order."
META = {"source": "api.json", "location": "paths./v2/checkout", "api_key": "POST /v2/checkout"}


@pytest.fixture
def env(tmp_data_dir, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_data_dir))
    monkeypatch.setenv("DB_DIR", str(tmp_data_dir / "db"))
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    monkeypatch.setenv("MIN_SIMILARITY", "0")
    return get_settings()


@pytest.fixture
def store(env):
    return ProfileStore(settings=env)


def test_schema_defaults_follow_env(env):
    sch = S.schema(env)
    keys = {s["key"]: s for step in sch["steps"] for s in step["settings"]}
    assert keys["chunk_size"]["default"] == env.chunk_size and keys["chunk_size"]["reindex"] is True
    assert keys["retrieval_k"]["reindex"] is False and keys["mode_hybrid"]["default"] is True
    assert {st["id"] for st in sch["steps"]} == {"chunking", "embedding", "retrieval", "generation", "agent", "answer_check", "guards"}
    assert all(st["slice"] in ("S1", "S2", "S3", "S5") for st in sch["steps"])


def test_default_profile_is_builtin(store, env):
    p = store.get("default")
    assert p["builtin"] and p["values"]["chunk_size"] == env.chunk_size and store.active_id() == "default"
    with pytest.raises(ValueError, match="cannot be deleted"):
        store.delete("default")
    with pytest.raises(ValueError, match="cannot be changed"):
        store.update("default", name="x")


def test_create_update_duplicate_delete(store):
    a = store.create("Small chunks", {"chunk_size": 400, "chunk_overlap": 50})
    assert a["id"] == "small-chunks" and a["values"]["chunk_size"] == 400
    dup = store.create("Small chunks 2", from_id=a["id"], values={"retrieval_k": 3})
    assert dup["values"]["chunk_size"] == 400 and dup["values"]["retrieval_k"] == 3
    with pytest.raises(ValueError, match="Another profile"):
        store.create("small CHUNKS")
    renamed = store.update(a["id"], name="Tiny", values={"retrieval_k": 12})
    assert renamed["name"] == "Tiny" and renamed["values"]["retrieval_k"] == 12
    store.delete(dup["id"])
    assert [p["id"] for p in store.list()] == ["default", "small-chunks"]
    with pytest.raises(ProfileNotFound):
        store.get("nope")


@pytest.mark.parametrize("values, message", [
    ({"nope": 1}, "unknown setting"),
    ({"retrieval_k": 0}, "minimum"),
    ({"retrieval_k": 2.5}, "whole number"),
    ({"retrieval_k": "5"}, "number"),
    ({"fusion_weight": 1.5}, "maximum"),
    ({"chunk_overlap": 900, "chunk_size": 800}, "smaller"),
    ({"agent_reasoning_effort": "extreme"}, "pick one"),
    ({"mode_semantic": False, "mode_keyword": False, "mode_hybrid": False}, "at least one"),
    ({"mode_semantic": False}, "Hybrid"),
    ({"mode_hybrid": False, "retrieval_default_mode": "hybrid"}, "default mode"),
])
def test_validation(store, values, message):
    with pytest.raises(ValueError, match=message):
        store.create("bad", values)


def test_activate_and_resolve_overlay(store, env):
    p = store.create("Wide", {"retrieval_k": 20, "mode_keyword": False, "mode_hybrid": False, "retrieval_default_mode": "semantic",
                              "agent_reasoning_effort": "high", "agent_max_tool_calls": 2})
    assert resolve_settings(base=env, store=store).retrieval_k == env.retrieval_k  # default still active
    store.activate(p["id"])
    s = resolve_settings(base=env, store=store)
    assert (s.retrieval_k, s.retrieval_modes, s.retrieval_default_mode) == (20, ("semantic",), "semantic")
    assert s.agent_max_tool_calls == 2 and s.agent_reasoning_effort == "high" and s.chat_model == env.chat_model
    assert resolve_settings("default", base=env, store=store).retrieval_k == env.retrieval_k  # explicit id beats active
    with use_profile("default"):
        assert resolve_settings(base=env).retrieval_k == env.retrieval_k
    store.delete(p["id"])  # deleting the active profile falls back to default
    assert store.active_id() == "default"


def test_resolve_without_database_returns_env(env):
    assert resolve_settings(base=env) == env
    assert not (env.db_dir / "profiles.sqlite").exists()
    with pytest.raises(ProfileNotFound):
        resolve_settings("other", base=env)


def test_diff(store):
    a = store.create("A", {"retrieval_k": 3, "chunk_size": 500, "chunk_overlap": 50})
    d = {x["key"]: x for x in store.diff("default", a["id"])}
    assert set(d) == {"retrieval_k", "chunk_size", "chunk_overlap"}
    assert d["chunk_size"]["reindex"] and d["chunk_size"]["right"] == 500 and not d["retrieval_k"]["reindex"]
    assert diff_values(a["values"], a["values"]) == []


def test_needs_reindex_until_index_is_marked(store, env):
    p = store.create("Chunky", {"chunk_size": 1200, "retrieval_k": 3})
    assert store.reindex_keys("default") == []
    assert store.reindex_keys(p["id"]) == ["chunk_size"]
    store.mark_indexed(S.overlay(env, p["values"]))
    assert store.reindex_keys(p["id"]) == [] and store.reindex_keys("default") == ["chunk_size"]


def test_search_uses_the_active_profile(env, store):
    from core.retrieval import Stores, search

    vec = ChromaVectorStore(DeterministicFakeEmbedding(size=256), env.db_dir / "chroma", "chunks_fake")
    vec.upsert_documents([Document(page_content=CHUNK, metadata=META)], ["api:0"])
    kw = SQLiteKeywordStore(env.db_dir / "keywords_fake.sqlite")
    kw.upsert(["api:0"], [CHUNK], [META])
    stores = Stores(vec, kw)
    p = store.create("Keyword only", {"mode_semantic": False, "mode_hybrid": False, "retrieval_default_mode": "keyword",
                                      "retrieval_k": 2})
    assert search("checkout", stores=stores).modes == ["hybrid"]
    store.activate(p["id"])
    report = search("checkout", stores=stores)
    assert report.modes == ["keyword"] and report.k == 2
    with pytest.raises(ValueError, match="not enabled"):
        search("checkout", ["semantic"], stores=stores)
    assert search("checkout", ["semantic"], stores=stores, profile_id="default").modes == ["semantic"]
    kw.close()


def test_run_config_records_the_profile(env, store):
    from core.eval.runner import EvalConfig, run_eval
    from core.eval.testset import TestItem
    from core.retrieval import Stores

    vec = ChromaVectorStore(DeterministicFakeEmbedding(size=256), env.db_dir / "chroma", "chunks_fake")
    vec.upsert_documents([Document(page_content=CHUNK, metadata=META)], ["api:0"])
    kw = SQLiteKeywordStore(env.db_dir / "keywords_fake.sqlite")
    kw.upsert(["api:0"], [CHUNK], [META])
    p = store.create("K1", {"retrieval_k": 1})
    items = [TestItem(id="q1", question="POST /v2/checkout", expected_apis=["POST /v2/checkout"])]
    run = run_eval(EvalConfig(answerer="none", modes=["keyword"], groups=["retrieval"], profile_id=p["id"]), "t",
                   stores=Stores(vec, kw), testset=items)
    assert run["config"]["k"] == 1  # the profile's k applies when the run sets none
    assert run["config"]["profile"]["id"] == "k1" and run["config"]["profile"]["values"]["retrieval_k"] == 1
    with pytest.raises(ValueError):
        run_eval(EvalConfig(answerer="none", groups=["retrieval"], profile_id="nope"), "t", stores=Stores(vec, kw), testset=items)
    kw.close()


@pytest.fixture
def client(env):
    vec = ChromaVectorStore(DeterministicFakeEmbedding(size=256), env.db_dir / "chroma", "chunks_fake")
    vec.upsert_documents([Document(page_content=CHUNK, metadata=META)], ["api:0"])
    kw = SQLiteKeywordStore(env.db_dir / "keywords_fake.sqlite")
    kw.upsert(["api:0"], [CHUNK], [META])
    kw.close()
    from api.app import create_app

    with TestClient(create_app(), raise_server_exceptions=False) as c:
        yield c


def test_api_crud_diff_activate(client):
    sch = client.get("/profiles/schema").json()
    assert sch["steps"][0]["id"] == "chunking"
    listing = client.get("/profiles").json()
    assert [p["id"] for p in listing] == ["default"] and listing[0]["active"] and not listing[0]["needs_reindex"]
    r = client.post("/profiles", json={"name": "Big", "values": {"chunk_size": 1500}})
    assert r.status_code == 201 and r.json()["needs_reindex"] and r.json()["reindex_keys"] == ["chunk_size"]
    assert client.post("/profiles", json={"name": "Big"}).status_code == 422  # duplicate name
    assert client.post("/profiles", json={"name": "Bad", "values": {"retrieval_k": 0}}).status_code == 422
    assert client.put("/profiles/default", json={"name": "x"}).status_code == 422
    assert client.put("/profiles/big", json={"values": {"retrieval_k": 4}}).json()["values"]["retrieval_k"] == 4
    d = client.get("/profiles/diff", params={"a": "default", "b": "big"}).json()["diff"]
    assert {x["key"] for x in d} == {"chunk_size", "retrieval_k"}
    assert client.get("/profiles/diff", params={"a": "default", "b": "zzz"}).status_code == 404
    assert client.post("/profiles/big/activate").json()["active"]
    assert client.get("/retrieval/config").json()["k"] == 4
    rep = client.post("/retrieval/search", json={"query": "checkout", "profile_id": "default"}).json()
    assert rep["k"] == get_settings().retrieval_k
    assert client.post("/profiles/zzz/activate").status_code == 404
    assert client.delete("/profiles/default").status_code == 422
    assert client.delete("/profiles/big").status_code == 200
    assert client.get("/profiles/big").status_code == 404
    assert next(p for p in client.get("/profiles").json() if p["id"] == "default")["active"]


def test_api_eval_run_with_profile(client):
    client.put("/eval/testset", json=[{"id": "q1", "question": "POST /v2/checkout", "expected_apis": ["POST /v2/checkout"]}])
    client.post("/profiles", json={"name": "Narrow", "values": {"retrieval_k": 1}})
    assert client.post("/eval/runs", json={"answerer": "none", "groups": ["retrieval"], "profile_id": "nope"}).status_code == 422
    rid = client.post("/eval/runs", json={"answerer": "none", "modes": ["keyword"], "groups": ["retrieval"],
                                          "profile_id": "narrow"}).json()["run_id"]
    for _ in range(100):
        run = client.get(f"/eval/runs/{rid}").json()
        if run["status"] != "running":
            break
        time.sleep(0.05)
    assert run["status"] == "done" and run["config"]["profile"]["name"] == "Narrow" and run["config"]["k"] == 1


def test_chat_unknown_profile_is_a_friendly_error(env):
    from core.agent.chat import chat
    from core.agent.runtime import AgentRuntime

    events = list(chat("s1", "hello there", profile_id="nope", runtime=AgentRuntime(agent=object())))
    assert events[0].type == "error" and events[0].data.code == "profile_not_found" and events[-1].type == "done"
