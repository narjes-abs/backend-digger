import time

import pytest
from fastapi.testclient import TestClient
from langchain_core.documents import Document
from langchain_core.embeddings import DeterministicFakeEmbedding

from core.storage import ChromaVectorStore, SQLiteKeywordStore

CHUNK = "POST /v2/checkout\nsummary: Pay for the cart and create the order."
META = {"source": "api.json", "location": "paths./v2/checkout", "api_key": "POST /v2/checkout"}


@pytest.fixture
def client(tmp_data_dir, monkeypatch):
    db = tmp_data_dir / "db"
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    monkeypatch.setenv("MIN_SIMILARITY", "0")
    monkeypatch.setenv("DATA_DIR", str(tmp_data_dir))
    monkeypatch.setenv("DB_DIR", str(db))
    vec = ChromaVectorStore(DeterministicFakeEmbedding(size=256), db / "chroma", "chunks_fake")
    vec.upsert_documents([Document(page_content=CHUNK, metadata=META)], ["api:0"])
    kw = SQLiteKeywordStore(db / "keywords_fake.sqlite")
    kw.upsert(["api:0"], [CHUNK], [META])
    kw.close()
    from api.app import create_app

    with TestClient(create_app(), raise_server_exceptions=False) as c:
        yield c


def _wait(client, run_id):
    for _ in range(100):
        run = client.get(f"/eval/runs/{run_id}").json()
        if run["status"] != "running":
            return run
        time.sleep(0.05)
    raise AssertionError("run did not finish")


def test_testset_put_get_and_validation(client):
    assert client.get("/eval/testset").json() == []
    body = [{"id": "q1", "question": "Checkout?", "expected_apis": ["POST /v2/checkout"], "reference": "x"}]
    assert client.put("/eval/testset", json=body).status_code == 200
    assert client.get("/eval/testset").json()[0]["id"] == "q1"
    assert client.put("/eval/testset", json=[body[0], body[0]]).status_code == 422
    assert client.put("/eval/testset", json=[{"id": "q2"}]).status_code == 422


def test_run_lifecycle_and_compare(client):
    assert client.post("/eval/runs", json={"groups": ["retrieval"], "answerer": "none"}).status_code == 422  # empty set
    client.put("/eval/testset", json=[{"id": "q1", "question": "POST /v2/checkout", "expected_apis": ["POST /v2/checkout"]}])
    ids = []
    for label in ("one", "two"):
        r = client.post("/eval/runs", json={"label": label, "answerer": "none", "modes": ["keyword"], "k": 3,
                                            "groups": ["retrieval"]})
        assert r.status_code == 200
        ids.append(r.json()["run_id"])
        run = _wait(client, ids[-1])
        assert run["status"] == "done" and run["summary"]["retrieval"]["hit_at_k"] == 1.0
        assert run["done"] == run["total"]
    listing = client.get("/eval/runs").json()
    assert {r["label"] for r in listing} == {"one", "two"} and "rows" not in listing[0]
    cmp = client.get("/eval/compare", params={"a": ids[0], "b": ids[1]}).json()
    assert cmp["metrics"][0]["better"] == "tie" and cmp["verdict"]
    assert client.get("/eval/compare", params={"a": ids[0], "b": "nope"}).status_code == 404
    assert client.delete(f"/eval/runs/{ids[0]}").status_code == 200
    assert client.get(f"/eval/runs/{ids[0]}").status_code == 404
    assert client.delete(f"/eval/runs/{ids[0]}").status_code == 404


def test_bad_run_request(client):
    assert client.post("/eval/runs", json={"answerer": "agent"}).status_code == 422


def test_tools_group_needs_the_agent_answerer(client):
    client.put("/eval/testset", json=[{"id": "q1", "question": "hi", "expected_tools": []}])
    for body in ({"answerer": "simple_rag", "groups": ["retrieval", "tools"]}, {"answerer": "none", "groups": ["tools"]}):
        r = client.post("/eval/runs", json=body)
        assert r.status_code == 422 and "agent" in str(r.json())
    assert client.post("/eval/runs", json={"answerer": "agent", "groups": ["tools"], "max_cost_usd": 0}).status_code == 422
    ts = client.get("/eval/testset").json()
    assert ts[0]["expected_tools"] == []  # [] survives the round trip


def test_run_without_a_cap_gets_the_server_default(client, monkeypatch):
    import api.app as app_module

    seen = []
    monkeypatch.setattr(app_module, "start_run", lambda *a, **k: seen.append(k["max_cost_usd"]) or "run-x")
    client.put("/eval/testset", json=[{"id": "q1", "question": "Checkout?", "reference": "x"}])
    monkeypatch.setenv("EVAL_MAX_COST_USD", "1.5")
    assert client.post("/eval/runs", json={"answerer": "none", "groups": ["retrieval"]}).status_code == 200
    assert client.post("/eval/runs", json={"answerer": "none", "groups": ["retrieval"], "max_cost_usd": 0.5}).status_code == 200
    monkeypatch.setenv("EVAL_MAX_COST_USD", "none")
    assert client.post("/eval/runs", json={"answerer": "none", "groups": ["retrieval"]}).status_code == 200
    assert seen == [1.5, 0.5, None]


def test_a_running_run_cannot_be_deleted_and_can_be_cancelled(client):
    from core.eval import runner

    store = client.app.state.eval_runs
    store.create({"run_id": "r-live", "label": "live", "started_at": "2026-01-01T00:00:00Z", "status": "running",
                  "total": 1, "config": {"answerer": "none"}})
    runner.reserve_run("r-live")
    try:
        res = client.delete("/eval/runs/r-live")
        assert res.status_code == 409 and "cancel" in res.json()["detail"].lower()
        assert store.get("r-live") is not None
        assert client.post("/eval/runs/r-live/cancel").json() == {"cancelling": "r-live"}
        assert client.post("/eval/runs/nope/cancel").status_code == 404
    finally:
        runner._release("r-live")
    store.finish({"run_id": "r-live", "status": "failed", "config": {"answerer": "none"}, "rows": []})
    assert client.delete("/eval/runs/r-live").status_code == 200


def test_starting_too_many_runs_is_a_409(client):
    from core.eval import runner

    client.put("/eval/testset", json=[{"id": "q1", "question": "POST /v2/checkout", "expected_apis": []}])
    ids = ["lim-a", "lim-b"]
    for i in ids:
        runner.reserve_run(i)
    try:
        res = client.post("/eval/runs", json={"answerer": "none", "modes": ["keyword"], "groups": ["retrieval"]})
        assert res.status_code == 409 and "limit" in res.json()["detail"]
    finally:
        for i in ids:
            runner._release(i)
