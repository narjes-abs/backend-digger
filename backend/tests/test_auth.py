"""Clerk auth: 401 / 403 / 200 by role and the source stripping for users. The token verifier is mocked (no network)."""

import json

import pytest
from fakes import make_env, tool_msg
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage

from api import auth
from api.chat_privacy import redact_event
from core.contracts.chat_events import ChatEventAdapter

REAL_CURRENT_USER = auth.current_user  # captured before the autouse fixture in conftest.py replaces it
TOKENS = {"dev-token": {"sub": "user_dev", "role": "developer"}, "user-token": {"sub": "user_plain"},
          "claim-token": {"sub": "user_claim", "public_metadata": {"role": "developer"}},
          "new-token": {"sub": "user_new"}}
FETCHED_META = {"user_plain": {"role": "user"}, "user_dev": {"role": "developer"}}


@pytest.fixture
def client(tmp_data_dir, monkeypatch):
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    monkeypatch.setenv("CLERK_SECRET_KEY", "placeholder-not-a-real-key")
    monkeypatch.setenv("DATA_DIR", str(tmp_data_dir))
    monkeypatch.setenv("DB_DIR", str(tmp_data_dir / "db"))
    monkeypatch.setenv("LOGS_DIR", str(tmp_data_dir / "logs"))
    monkeypatch.setattr(auth, "current_user", REAL_CURRENT_USER)
    calls = []

    def fake_verify(headers, secret, parties):
        token = headers["authorization"].split(" ", 1)[1]
        return TOKENS.get(token)

    def fake_fetch(user_id, secret):
        calls.append(user_id)
        return FETCHED_META.get(user_id)

    monkeypatch.setattr(auth, "verify_token", fake_verify)
    monkeypatch.setattr(auth, "fetch_meta", fake_fetch)
    auth.clear_role_cache()
    from api.app import create_app
    from core.logs import reset_loggers

    reset_loggers()
    with TestClient(create_app(), raise_server_exceptions=False) as c:
        kwargs, *_ = make_env(tmp_data_dir, [tool_msg(("search_knowledge_base", {"query": "checkout"})),
                                              AIMessage(content="Checkout uses POST /v2/checkout.")])
        c.app.state.chat_kwargs = kwargs
        c.fetch_calls = calls
        yield c
    auth.clear_role_cache()
    reset_loggers()


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def test_health_is_open(client):
    assert client.get("/health").status_code == 200


def test_401_without_token_or_with_bad_token(client):
    assert client.get("/eval/runs").status_code == 401
    assert client.post("/chat", json={"session_id": "s", "message": "hi"}).status_code == 401
    assert client.get("/eval/runs", headers=bearer("nope")).status_code == 401
    assert client.get("/eval/runs", headers={"Authorization": "Basic abc"}).status_code == 401


def test_fails_closed_without_secret_key(client, monkeypatch):
    monkeypatch.setenv("CLERK_SECRET_KEY", "")
    assert client.get("/eval/runs", headers=bearer("dev-token")).status_code == 401


def test_403_for_user_on_developer_routes(client):
    h = bearer("user-token")
    for method, path in (("get", "/eval/runs"), ("get", "/ingest/runs"), ("get", "/analytics/overview"),
                         ("get", "/logs/areas"), ("get", "/profiles"), ("get", "/feedback"), ("get", "/assistant/status"),
                         ("post", "/retrieval/search")):
        assert getattr(client, method)(path, headers=h).status_code == 403, path


def test_200_for_developer_and_token_claim(client):
    assert client.get("/eval/runs", headers=bearer("dev-token")).status_code == 200
    assert client.get("/eval/runs", headers=bearer("claim-token")).status_code == 200
    assert client.fetch_calls == []  # both tokens carry the role: no Clerk lookup


def test_role_lookup_is_cached(client):
    for _ in range(3):
        client.get("/eval/runs", headers=bearer("user-token"))
    assert client.fetch_calls == ["user_plain"]


def test_lookup_failure_gives_least_privilege(client, monkeypatch):
    monkeypatch.setattr(auth, "fetch_meta", lambda *_: None)
    assert client.get("/eval/runs", headers=bearer("dev-token")).status_code == 200  # claim in token still wins
    TOKENS["no-claim"] = {"sub": "user_unknown"}
    try:
        assert client.get("/eval/runs", headers=bearer("no-claim")).status_code == 403  # Clerk unreachable: no access
    finally:
        del TOKENS["no-claim"]


def test_preflight_passes_without_token(client):
    r = client.options("/chat", headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "POST"})
    assert r.status_code == 200


def test_feedback_post_for_user(client):
    body = {"session_id": "s", "message_id": "m", "rating": "up"}
    assert client.post("/feedback", json=body).status_code == 401
    assert client.post("/feedback", json=body, headers=bearer("user-token")).status_code == 200


def _events(r):
    return [ChatEventAdapter.validate_python(json.loads(b[6:])) for b in r.text.split("\n\n") if b]


def test_chat_user_sees_source_types_only(client):
    r = client.post("/chat", json={"session_id": "s1", "message": "checkout"}, headers=bearer("user-token"))
    assert r.status_code == 200
    events = _events(r)
    assert {e.type for e in events}.isdisjoint({"tool_call", "tool_result"})
    for e in events:
        if e.type == "source":
            assert (e.data.title, e.data.location, e.data.snippet) == ("", "", "")
        if e.type == "result":
            assert e.data.group
            assert all((x.source, x.location, x.snippet) == ("", "", "") for x in e.data.evidence)
            assert "found in" not in e.data.match_reason


def test_chat_developer_sees_full_detail(client):
    r = client.post("/chat", json={"session_id": "s2", "message": "checkout"}, headers=bearer("dev-token"))
    types = {e.type for e in _events(r)}
    assert {"tool_call", "tool_result"} <= types


def _result_event():
    return ChatEventAdapter.validate_python({
        "v": 1, "session_id": "s", "seq": 1, "type": "result",
        "data": {"id": "r1", "api_key": "GET /a", "group": "docs", "method": "GET", "path": "/a", "title": "A", "score": 0.9,
                 "match_reason": "Retrieved by searching; found in team/a.md (2 passages)", "status": "active", "platforms": [],
                 "evidence": [{"kind": "chunk", "source": "team/a.md", "location": "L3", "snippet": "secret text"}]}})


def test_redact_event_is_pure_and_role_based():
    ev = _result_event()
    assert redact_event(ev, "developer") is ev
    out = redact_event(ev, "user")
    assert out.data.evidence[0].kind == "chunk" and out.data.evidence[0].source == ""
    assert out.data.match_reason == "Retrieved by searching"
    assert ev.data.evidence[0].source == "team/a.md"  # the input is not changed


def test_new_account_is_pending_until_approved(client):
    for path in ("/eval/runs", "/profiles"):
        r = client.get(path, headers=bearer("new-token"))
        assert r.status_code == 403 and "waiting" in r.json()["detail"]
    assert client.get("/eval/runs", headers=bearer("dev-token")).status_code == 200
