"""Sticky fallback: after the main model's provider fails, its use goes to the backup first for a cooldown."""

import asyncio
from dataclasses import replace

import httpx
import openai
import pytest
from fakes import STUB_TOOLS, ScriptedChatModel, tool_msg
from langchain_core.messages import AIMessage, HumanMessage
from pydantic import Field

from core.config import get_settings
from core.llm import policy as F
from core.llm.fallback import FallbackChatModel
from core.llm.policy import ModelUnavailable, use_recorder

MAIN, BACKUP = "openai/gpt-5-mini", "anthropic/claude-haiku-5.5"


def status_error(code: int) -> openai.APIStatusError:
    resp = httpx.Response(code, request=httpx.Request("POST", "http://localhost/v1/chat/completions"))
    cls = {400: openai.BadRequestError, 429: openai.RateLimitError, 503: openai.InternalServerError}.get(code, openai.APIStatusError)
    return cls(f"status {code}", response=resp, body=None)


def log_lines(area: str = "agent") -> list[str]:
    from core.logs import reset_loggers

    reset_loggers()
    path = get_settings().logs_dir / f"{area}.log"
    return path.read_text().splitlines() if path.exists() else []


class Clock:
    def __init__(self, t: float = 1_800_000_000.0) -> None:
        self.t = t

    def __call__(self) -> float:
        return self.t


@pytest.fixture
def clock(monkeypatch):
    c = Clock()
    monkeypatch.setattr(F.STICKY, "clock", c)
    return c


def pair(main_script, backup_script, use="chat"):
    main, backup = ScriptedChatModel(script=main_script), ScriptedChatModel(script=backup_script)
    return FallbackChatModel(main=main, backup=backup, use=use, main_id=MAIN, backup_id=BACKUP), main, backup


def test_main_failure_sends_the_next_call_straight_to_the_backup(clock):
    llm, main, backup = pair([status_error(503), AIMessage(content="main")], [AIMessage(content="backup")])
    assert llm.invoke("1").content == "backup" and main.calls == 1
    with use_recorder() as rec:
        assert llm.invoke("2").content == "backup"
    assert main.calls == 1 and backup.calls == 2  # the main was not tried within the cooldown
    assert rec["calls"] == [("chat", BACKUP)] and rec["fallbacks"] == []  # not a fallback: no switch, no log line
    lines = log_lines()
    assert sum("model_fallback" in ln for ln in lines) == 1
    sticky = [ln for ln in lines if "model_sticky " in ln]
    assert len(sticky) == 1 and " WARN " in sticky[0]
    assert f"use=chat main={MAIN} backup={BACKUP}" in sticky[0] and "until=2027-01-15T08:01:00+00:00" in sticky[0]


def test_after_the_cooldown_the_main_is_tried_and_success_closes_it(clock):
    llm, main, backup = pair([status_error(503), AIMessage(content="main")], [AIMessage(content="backup")])
    llm.invoke("1")
    clock.t += 59
    assert llm.invoke("2").content == "backup" and main.calls == 1
    clock.t += 2  # 61 s after the failure
    assert llm.invoke("3").content == "main" and main.calls == 2
    assert llm.invoke("4").content == "main" and main.calls == 3 and backup.calls == 2
    end = [ln for ln in log_lines() if "model_sticky_end" in ln]
    assert len(end) == 1 and " INFO " in end[0] and f"use=chat main={MAIN}" in end[0]


def test_main_failing_again_after_the_cooldown_reopens_it(clock):
    llm, main, backup = pair([status_error(503)], [AIMessage(content="backup")])
    llm.invoke("1")
    clock.t += 61
    llm.invoke("2")  # main tried again, fails, backup answers, cooldown re-opened
    assert main.calls == 2
    llm.invoke("3")
    assert main.calls == 2 and backup.calls == 3
    assert sum("model_sticky " in ln for ln in log_lines()) == 2  # logged once per opening


def test_cooldown_zero_keeps_the_old_rule(clock, monkeypatch):
    monkeypatch.setenv("LLM_BACKUP_COOLDOWN_S", "0")
    llm, main, backup = pair([status_error(503)], [AIMessage(content="backup")])
    llm.invoke("1")
    llm.invoke("2")
    assert main.calls == 2 and backup.calls == 2
    assert not any("model_sticky" in ln for ln in log_lines())


def test_cooldown_is_read_per_request(clock, monkeypatch):
    llm, main, _backup = pair([status_error(503), AIMessage(content="main")], [AIMessage(content="backup")])
    llm.invoke("1")
    monkeypatch.setenv("LLM_BACKUP_COOLDOWN_S", "10")  # shortened while open
    clock.t += 11
    assert llm.invoke("2").content == "main" and main.calls == 2


def test_backup_failure_during_cooldown_tries_the_main_once(clock):
    llm, main, backup = pair([status_error(503), AIMessage(content="main")], [AIMessage(content="b1"), status_error(502)])
    llm.invoke("1")
    with use_recorder() as rec:
        assert llm.invoke("2").content == "main"
    assert main.calls == 2 and backup.calls == 2
    assert rec["calls"] == [("chat", MAIN)] and rec["fallbacks"] == [("chat", BACKUP, MAIN)]
    assert any("model_sticky_end" in ln for ln in log_lines())
    assert llm.invoke("3").content == "main" and main.calls == 3  # closed: the main goes first again


def test_both_down_during_cooldown_is_still_model_unavailable(clock):
    llm, main, backup = pair([status_error(503)], [AIMessage(content="b1"), status_error(502)])
    llm.invoke("1")
    with pytest.raises(ModelUnavailable):
        llm.invoke("2")
    assert main.calls == 2 and backup.calls == 2
    assert F.STICKY.active("chat", MAIN)  # the main's failure keeps it open


def test_both_down_still_opens_the_cooldown(clock):
    llm, _main, _backup = pair([status_error(503)], [status_error(502)])
    with pytest.raises(ModelUnavailable):
        llm.invoke("1")
    assert F.STICKY.active("chat", MAIN)


def test_validation_error_never_opens_and_backup_400_is_raised(clock):
    llm, _main, backup = pair([status_error(400)], [AIMessage(content="never")])
    with pytest.raises(openai.BadRequestError):
        llm.invoke("1")
    assert backup.calls == 0 and not F.STICKY.active("chat", MAIN)
    llm, main, _backup = pair([status_error(503)], [AIMessage(content="b"), status_error(400)])
    llm.invoke("1")
    with pytest.raises(openai.BadRequestError):
        llm.invoke("2")
    assert main.calls == 1  # a request error of the backup does not switch models


def test_cooldown_is_per_use_and_main(clock):
    llm, _m, _b = pair([status_error(503)], [AIMessage(content="b")], use="crag")
    llm.invoke("1")
    other, main, _b2 = pair([AIMessage(content="main")], [AIMessage(content="b")], use="chat")
    assert other.invoke("x").content == "main" and main.calls == 1
    assert F.STICKY.active("crag", MAIN) and not F.STICKY.active("chat", MAIN)


def test_stream_and_async_follow_the_cooldown(clock):
    llm, main, backup = pair([status_error(503)], [AIMessage(content="from backup")])
    llm.invoke("1")
    assert "".join(str(c.content) for c in llm.stream("2")) == "from backup"
    assert asyncio.run(llm.ainvoke("3")).content == "from backup"

    async def astream() -> str:
        return "".join([str(c.content) async for c in llm.astream("4")])

    assert asyncio.run(astream()) == "from backup"
    assert main.calls == 1 and backup.calls == 4


def test_stream_falls_back_to_the_main_when_the_backup_fails_first(clock):
    llm, main, _backup = pair([status_error(503), AIMessage(content="main text")], [AIMessage(content="b"), status_error(503)])
    llm.invoke("1")
    assert "".join(str(c.content) for c in llm.stream("2")) == "main text" and main.calls == 2


def test_turn_settings_cooldown_wins(clock, monkeypatch):
    from core.agent.agent import use_turn_settings

    llm, main, _backup = pair([status_error(503), AIMessage(content="main")], [AIMessage(content="b")])
    with use_turn_settings(replace(get_settings(), llm_backup_cooldown_s=0)):
        llm.invoke("1")
        llm.invoke("2")
    assert main.calls == 2  # cooldown 0 for this turn: never opened


# ---- the agent middleware ------------------------------------------------------------------------------------------

def test_agent_goes_straight_to_the_backup_within_the_cooldown(clock):
    from langgraph.checkpoint.memory import InMemorySaver

    from core.agent.agent import build_agent

    answer = tool_msg(("AgentAnswer", {"kind": "search", "headline": "x", "items": []}))
    main = ScriptedChatModel(script=[status_error(503)])
    backup = ScriptedChatModel(script=[answer])
    s = replace(get_settings(), chat_model=MAIN, llm_chat_backup=BACKUP)
    agent = build_agent(InMemorySaver(), tools=STUB_TOOLS, model=main, backup=backup, use="chat", settings=s)
    with use_recorder() as rec:
        agent.invoke({"messages": [HumanMessage(content="q1")]}, {"configurable": {"thread_id": "t1"}})
    assert main.calls == 1 and backup.calls == 1 and len(rec["fallbacks"]) == 1
    with use_recorder() as rec:
        agent.invoke({"messages": [HumanMessage(content="q2")]}, {"configurable": {"thread_id": "t2"}})
    assert main.calls == 1 and backup.calls == 2 and rec["agent"] == BACKUP and rec["fallbacks"] == []
    clock.t += 61
    main.script = [answer]
    agent.invoke({"messages": [HumanMessage(content="q3")]}, {"configurable": {"thread_id": "t3"}})
    assert main.calls == 2 and backup.calls == 2
    assert any("model_sticky_end" in ln for ln in log_lines())


def test_agent_both_down_within_the_cooldown_is_model_unavailable(clock):
    from langgraph.checkpoint.memory import InMemorySaver

    from core.agent.agent import build_agent

    main = ScriptedChatModel(script=[status_error(503)])
    backup = ScriptedChatModel(script=[tool_msg(("AgentAnswer", {"kind": "search", "headline": "x", "items": []})),
                                       status_error(503)])
    s = replace(get_settings(), chat_model=MAIN, llm_chat_backup=BACKUP)
    agent = build_agent(InMemorySaver(), tools=STUB_TOOLS, model=main, backup=backup, use="chat", settings=s)
    agent.invoke({"messages": [HumanMessage(content="q1")]}, {"configurable": {"thread_id": "t1"}})
    with pytest.raises(ModelUnavailable):
        agent.invoke({"messages": [HumanMessage(content="q2")]}, {"configurable": {"thread_id": "t2"}})
    assert main.calls == 2 and backup.calls == 2


def test_retry_split_gives_the_backup_the_larger_share_during_a_cooldown(clock):
    from core.agent.turn import retry_model

    class Timed(ScriptedChatModel):
        model_kwargs: dict = Field(default_factory=dict)
        reasoning_effort: str | None = None

    llm = FallbackChatModel(main=Timed(script=[status_error(503)]), backup=Timed(script=[AIMessage(content="b")]),
                            use="crag", main_id=MAIN, backup_id=BACKUP)
    s = get_settings()
    out = retry_model(llm, s, 30.0)
    assert out.main.model_kwargs["timeout"] > out.backup.model_kwargs["timeout"]
    llm.invoke("1")  # opens the cooldown
    out = retry_model(llm, s, 30.0)
    assert out.backup.model_kwargs["timeout"] > out.main.model_kwargs["timeout"]


def test_expired_cooldown_is_dropped_and_end_logged_only_on_main_success(clock):
    llm, _main, _backup = pair([status_error(503), AIMessage(content="main")], [AIMessage(content="backup")])
    llm.invoke("1")
    assert F.STICKY.active("chat", MAIN) is True
    clock.t += 61
    assert F.STICKY.active("chat", MAIN) is False
    assert ("chat", MAIN) not in F.STICKY._opened
    assert not [ln for ln in log_lines() if "model_sticky_end" in ln]  # expiry alone logs nothing
    assert llm.invoke("2").content == "main"
    assert len([ln for ln in log_lines() if "model_sticky_end" in ln]) == 1
