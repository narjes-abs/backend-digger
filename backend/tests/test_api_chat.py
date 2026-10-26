import json

import pytest
from fakes import make_env, tool_msg
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage

from core.contracts.chat_events import ChatEventAdapter


@pytest.fixture
def client(tmp_data_dir, monkeypatch):
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    monkeypatch.setenv("DATA_DIR", str(tmp_data_dir))
    monkeypatch.setenv("DB_DIR", str(tmp_data_dir / "db"))
    monkeypatch.setenv("LOGS_DIR", str(tmp_data_dir / "logs"))
    from api.app import create_app
    from core.logs import reset_loggers

    reset_loggers()
    with TestClient(create_app(), raise_server_exceptions=False) as c:
        kwargs, *_ = make_env(tmp_data_dir, [tool_msg(("search_knowledge_base", {"query": "checkout"})),
                                              AIMessage(content="Checkout uses POST /v2/checkout.")])
        c.app.state.chat_kwargs = kwargs
        yield c
    reset_loggers()


def sse_events(response):
    assert response.headers["content-type"].startswith("text/event-stream")
    body = response.text
    assert body.endswith("\n\n")
    blocks = body.split("\n\n")[:-1]
    events = []
    for block in blocks:
        assert block.startswith("data: ") and "\n" not in block  # one JSON event per data line
        events.append(ChatEventAdapter.validate_python(json.loads(block[len("data: "):])))
    return events


def test_chat_streams_contract_events(client, tmp_data_dir):
    r = client.post("/chat", json={"session_id": "s1", "message": "Which APIs does checkout use?"})
    assert r.status_code == 200
    ev = sse_events(r)
    assert [e.seq for e in ev] == list(range(len(ev)))
    kinds = [e.type for e in ev]
    assert kinds[-1] == "done" and "tool_call" in kinds and "result" in kinds and "token" in kinds
    raw = [json.loads(b[6:]) for b in r.text.split("\n\n")[:-1]]
    assert all(None not in d["data"].values() for d in raw)  # absent fields are left out, not null
    line = [ln for ln in (tmp_data_dir / "logs" / "api.log").read_text().splitlines() if "POST /chat" in ln][-1]
    assert "session=s1" in line and "last=done" in line and "Which APIs" not in line  # never the question text


def test_chat_guard_block_is_a_normal_stream(client):
    r = client.post("/chat", json={"session_id": "s2", "message": ""})
    assert r.status_code == 200
    ev = sse_events(r)
    assert [e.type for e in ev] == ["error", "done"] and ev[0].data.code == "empty"


def test_chat_accepts_focus_id_and_rejects_bad_body(client):
    ok = client.post("/chat", json={"session_id": "s3", "message": "tell me more", "focus_id": "r_x"})
    assert ok.status_code == 200 and sse_events(ok)[-1].type == "done"
    assert client.post("/chat", json={"message": "no session"}).status_code == 422
