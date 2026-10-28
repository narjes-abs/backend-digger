"""LLM registry, per-use models with backups, provider fallback, and pricing by the model actually used."""

import asyncio
import json
import sqlite3
from dataclasses import replace
from datetime import UTC, datetime

import httpx
import openai
import pytest
from fakes import (
    STUB_TOOLS,
    ScriptedChatModel,
    TranslatorLLM,
    counted_llm,
    make_env,
    tool_msg,
)
from langchain_core.messages import AIMessage, HumanMessage
from pydantic import BaseModel

from core.config import get_settings
from core.llm import registry as REG
from core.llm.fallback import FallbackChatModel
from core.llm.policy import ModelUnavailable, is_provider_error, use_recorder

MAIN, BACKUP = "openai/gpt-5-mini", "anthropic/claude-haiku-5.5"
SEARCH = tool_msg(("search_knowledge_base", {"query": "checkout"}))
GOOD = {"kind": "search", "headline": "Checkout uses one API.",
        "items": [{"label": "Pay for the cart", "api_key": "POST /v2/checkout", "detail": "creates the order"}]}
INVENTED = {"kind": "search", "headline": "Checkout uses two APIs.",
            "items": [{"label": "Pay", "api_key": "POST /v2/checkout"}, {"label": "Gift", "api_key": "POST /v2/gift-cards"}]}


def status_error(code: int) -> openai.APIStatusError:
    resp = httpx.Response(code, request=httpx.Request("POST", "http://localhost/v1/chat/completions"))
    cls = {400: openai.BadRequestError, 429: openai.RateLimitError, 503: openai.InternalServerError}.get(code, openai.APIStatusError)
    return cls(f"status {code}", response=resp, body=None)


def answer_msg(args: dict) -> AIMessage:
    return tool_msg(("AgentAnswer", args))


def log_lines(area: str = "agent") -> list[str]:
    from core.logs import reset_loggers

    reset_loggers()
    path = get_settings().logs_dir / f"{area}.log"
    return path.read_text().splitlines() if path.exists() else []


def settings(**kw):
    return replace(get_settings(), chat_model=MAIN, llm_chat_backup=BACKUP, **kw)


# ---- registry ------------------------------------------------------------------------------------------------------

def test_registry_has_the_five_models_and_prices():
    assert [m.id for m in REG.MODELS] == ["openai/gpt-5-mini", "openai/gpt-4.1-mini", "anthropic/claude-haiku-5.5",
                                         "anthropic/claude-haiku-4.5", "google/gemini-2.5-flash"]
    assert REG.price("anthropic/claude-haiku-4.5") == (1.00, 5.00)
    assert REG.price("google/gemini-2.5-flash") == (0.30, 2.50)
    assert REG.price("gpt-5-mini-2025-08-07") == (0.25, 2.00)  # provider-reported name -> registry entry
    assert REG.price("someone/unknown", fallback="openai/gpt-4.1-mini") == (0.40, 1.60)  # unknown -> the fallback's
    assert REG.price(None) == (0.25, 2.00)
    for u in REG.USES:
        assert u.model in REG.BY_ID and u.backup in REG.BY_ID and u.model != u.backup


def test_env_defaults_per_use(monkeypatch):
    monkeypatch.setenv("CHAT_MODEL", "anthropic/claude-haiku-5.5")  # equals the chat backup default
    monkeypatch.setenv("LLM_CRAG_EFFORT", "high")
    s = get_settings()
    assert s.chat_model == "anthropic/claude-haiku-5.5" and s.llm_chat_backup != s.chat_model
    assert (s.llm_crag_model, s.llm_crag_backup, s.llm_crag_effort) == ("anthropic/claude-haiku-5.5", "openai/gpt-5-mini", "high")
    assert (s.llm_eval_judge_model, s.llm_eval_judge_backup) == ("google/gemini-2.5-flash", "openai/gpt-5-mini")
    assert (s.llm_assistant_model, s.llm_assistant_backup) == ("openai/gpt-5-mini", "google/gemini-2.5-flash")
    monkeypatch.delenv("CHAT_MODEL")
    assert get_settings().chat_model == "openai/gpt-5-mini"  # CHAT_MODEL unset: the registry default


# ---- profile schema ------------------------------------------------------------------------------------------------

def test_llm_step_shape():
    from core.profiles.schema import schema

    env = get_settings()
    step = next(s for s in schema(env)["steps"] if s["id"] == "generation")
    assert step["label"] == "LLM" and step["slice"] == "S3"
    assert step["group_selector"]["label"] == "Use for"
    assert [o["value"] for o in step["group_selector"]["options"]] == ["chat", "crag", "assistant"]  # evaluation models are chosen per run
    by = {s["key"]: s for s in step["settings"]}
    assert len(by) == 10 and all(s.get("group") for s in step["settings"] if s["key"] != "llm_backup_cooldown_s")
    cool = by["llm_backup_cooldown_s"]  # ungrouped: applies to every use
    assert "group" not in cool and cool["type"] == "number" and (cool["min"], cool["max"], cool["step"]) == (0, 600, 10)
    assert cool["default"] == 60 and cool["label"] == "Backup cooldown (seconds)"
    assert {"chat_model", "llm_chat_backup", "agent_reasoning_effort"} <= by.keys()
    for use in ("crag", "assistant"):
        assert {f"llm_{use}_model", f"llm_{use}_backup", f"llm_{use}_effort"} <= by.keys()
    assert by["chat_model"]["type"] == "select" and by["chat_model"]["group"] == "chat"
    assert by["chat_model"]["options"][0] == {"value": "openai/gpt-5-mini", "label": "GPT-5 mini ($0.25 / $2.00 per 1M)"}
    assert [o["value"] for o in by["llm_crag_effort"]["options"]] == ["", "low", "medium", "high"]
    assert not any("eval" in k for k in by)  # the evaluation answer and judge are no pipeline settings
    assert by["llm_crag_backup"]["default"] == "openai/gpt-5-mini" and by["chat_model"]["default"] == env.chat_model
    assert "Used only when" in by["llm_chat_backup"]["help"]
    others = [s for st in schema(env)["steps"] if st["id"] != "generation" for s in st["settings"]]
    assert all("group" not in s for s in others)


def test_backup_equal_to_model_is_rejected():
    from core.profiles import ProfileStore

    store = ProfileStore()
    with pytest.raises(ValueError, match="Corrective RAG: the backup model must differ from the model"):
        store.create("Same", {"llm_crag_model": "openai/gpt-5-mini", "llm_crag_backup": "openai/gpt-5-mini"})
    with pytest.raises(ValueError, match="User chat"):
        store.create("Same2", {"llm_chat_backup": get_settings().chat_model})
    with pytest.raises(ValueError, match="pick one of"):
        store.create("Bad", {"llm_crag_model": "someone/unknown"})
    p = store.create("Ok", {"llm_crag_model": "openai/gpt-4.1-mini", "llm_crag_backup": "google/gemini-2.5-flash"})
    assert p["values"]["llm_crag_model"] == "openai/gpt-4.1-mini"


def test_old_stored_profile_still_loads_and_resolves():
    from core.profiles import ProfileStore, resolve_settings

    store = ProfileStore()
    old = {"chat_model": "anthropic/claude-haiku-5.5", "agent_reasoning_effort": "minimal", "retrieval_k": 5,
           "judge_model": "x", "chat_price_in": 9}  # older keys, and ones that no longer exist
    with sqlite3.connect(store.db_path) as c:
        c.execute("INSERT INTO profiles (id, name, values_json, created_at, updated_at) VALUES (?,?,?,?,?)",
                  ("old", "Old", json.dumps(old), "2026-01-01", "2026-01-01"))
    p = store.get("old")
    assert p["values"]["chat_model"] == "anthropic/claude-haiku-5.5" and p["values"]["agent_reasoning_effort"] == "minimal"
    assert p["values"]["llm_chat_backup"] != "anthropic/claude-haiku-5.5"  # never stored: not left equal to the model
    assert "judge_model" not in p["values"] and "chat_price_in" not in p["values"]
    s = resolve_settings("old")
    assert s.chat_model == "anthropic/claude-haiku-5.5" and s.retrieval_k == 5 and s.llm_eval_judge_model
    assert store.update("old", values={"retrieval_k": 6})["values"]["retrieval_k"] == 6  # unrelated edits still save


# ---- provider errors -----------------------------------------------------------------------------------------------

def test_provider_error_rule():
    assert is_provider_error(status_error(503)) and is_provider_error(status_error(429))
    assert is_provider_error(status_error(502))  # a bare APIStatusError with a 5xx status
    assert is_provider_error(openai.APITimeoutError(request=httpx.Request("POST", "http://localhost")))
    assert is_provider_error(httpx.ConnectError("no route"))
    assert not is_provider_error(status_error(400)) and not is_provider_error(status_error(404))
    assert not is_provider_error(ValueError("bad json")) and not is_provider_error(RuntimeError("x"))


class Pick(BaseModel):
    name: str


def pair(main_script, backup_script, callbacks=None):
    main, backup = ScriptedChatModel(script=main_script), ScriptedChatModel(script=backup_script)
    return FallbackChatModel(main=main, backup=backup, use="chat", main_id=MAIN, backup_id=BACKUP, callbacks=callbacks), main, backup


def test_direct_call_falls_back_on_a_provider_error_and_logs_it():
    llm, main, backup = pair([status_error(503)], [AIMessage(content="from backup")])
    with use_recorder() as rec:
        out = llm.invoke("hi")
    assert out.content == "from backup" and main.calls == 1 and backup.calls == 1
    assert rec["calls"] == [("chat", BACKUP)]
    line = next(ln for ln in log_lines() if "model_fallback" in ln)
    assert " WARN " in line and "use=chat" in line and f"main={MAIN}" in line and f"backup={BACKUP}" in line and "reason=503" in line


def test_direct_call_streams_and_structured_output_through_the_backup():
    llm, _m, _b = pair([openai.APITimeoutError(request=httpx.Request("POST", "http://localhost"))],
                       [AIMessage(content="streamed text")])
    assert "".join(str(c.content) for c in llm.stream("hi")) == "streamed text"
    assert "reason=timeout" in next(ln for ln in log_lines() if "model_fallback" in ln)
    llm, _m, _b = pair([status_error(429)], [tool_msg(("Pick", {"name": "b"}))])
    assert llm.with_structured_output(Pick).invoke("pick") == Pick(name="b")


def test_direct_call_async_falls_back_too():
    llm, _m, backup = pair([status_error(503)], [AIMessage(content="async backup")])
    assert asyncio.run(llm.ainvoke("hi")).content == "async backup" and backup.calls == 1


def test_validation_error_does_not_fall_back():
    llm, _main, backup = pair([status_error(400)], [AIMessage(content="never")])
    with pytest.raises(openai.BadRequestError):
        llm.invoke("hi")
    assert backup.calls == 0 and not any("model_fallback" in ln for ln in log_lines())


def test_both_failing_raises_model_unavailable():
    llm, _m, _b = pair([status_error(503)], [status_error(502)])
    with pytest.raises(ModelUnavailable):
        llm.invoke("hi")


# ---- the agent (chat) ----------------------------------------------------------------------------------------------

def agent_env(tmp_data_dir, main_script, backup_script, llm=None, max_tool_calls=None):
    from langgraph.checkpoint.memory import InMemorySaver

    from core.agent.agent import build_agent

    env, *_ = make_env(tmp_data_dir, [AIMessage(content="unused")], llm=llm)
    main, backup = ScriptedChatModel(script=main_script), ScriptedChatModel(script=backup_script)
    env["runtime"] = replace(env["runtime"], agent=build_agent(InMemorySaver(), tools=STUB_TOOLS, model=main, backup=backup,
                                                               use="chat", settings=settings(), max_tool_calls=max_tool_calls))
    return env, main, backup


def run(env, crag_llm=None, **kw):
    from core.agent.chat import chat

    if crag_llm is not None:
        env = {**env, "runtime": replace(env["runtime"], crag=crag_llm)}
    return list(chat("s1", "Which APIs does checkout use?", None, **env, settings=settings(), **kw))


def test_agent_falls_back_keeps_tools_and_the_structured_answer(tmp_data_dir, monkeypatch):
    monkeypatch.setenv("LLM_BACKUP_COOLDOWN_S", "0")  # 0 = the old rule: every model call tries the main first
    env, main, backup = agent_env(tmp_data_dir, [status_error(503)], [SEARCH, answer_msg(GOOD)])
    ev = run(env)
    types = [e.type for e in ev]
    assert "error" not in types and "tool_call" in types and "answer" in types
    answer = next(e.data for e in ev if e.type == "answer")
    assert answer.items[0].api_key == "POST /v2/checkout"
    assert ev[-1].data.model == BACKUP and main.calls == 2 and backup.calls == 2  # each model call tries the main first
    # DropWeakResults still grades what the (backup) model reads: the weak hit is left out
    tool_reply = next(m for m in backup.seen[-1] if m.type == "tool")
    assert "faq:0" not in tool_reply.content
    lines = log_lines()
    assert any("model_fallback" in ln and "use=chat" in ln and "reason=503" in ln for ln in lines)
    turn = [ln for ln in lines if " turn " in ln][-1]
    assert f"model={BACKUP}" in turn and "status=ok" in turn


def test_agent_tool_cap_still_applies_after_a_fallback(tmp_data_dir):
    pick = tool_msg(*[("search_knowledge_base", {"query": str(i)}) for i in range(3)])
    env, _main, _backup = agent_env(tmp_data_dir, [status_error(503)], [pick, answer_msg(GOOD)], max_tool_calls=2)
    out = env["runtime"].agent.invoke({"messages": [HumanMessage(content="q")]}, {"configurable": {"thread_id": "t"}})
    tool_msgs = [m for m in out["messages"] if m.type == "tool" and m.name == "search_knowledge_base"]
    assert len(tool_msgs) == 2 and out.get("structured_response") is not None


def test_done_and_turn_name_the_main_model_without_a_fallback(tmp_data_dir):
    env, _main, backup = agent_env(tmp_data_dir, [SEARCH, answer_msg(GOOD)], [AIMessage(content="never")])
    ev = run(env)
    assert ev[-1].data.model == MAIN and backup.calls == 0
    assert '"model":"openai/gpt-5-mini"' in ev[-1].model_dump_json(exclude_none=True)
    assert f"model={MAIN}" in [ln for ln in log_lines() if " turn " in ln][-1]


def test_agent_validation_error_does_not_fall_back(tmp_data_dir):
    env, _main, backup = agent_env(tmp_data_dir, [status_error(400)], [answer_msg(GOOD)])
    ev = run(env)
    assert ev[-2].type == "error" and ev[-2].data.code == "model_error" and backup.calls == 0


def test_agent_both_failing_is_model_unavailable(tmp_data_dir):
    env, _main, _backup = agent_env(tmp_data_dir, [status_error(503)], [status_error(500)])
    ev = run(env)
    err = ev[-2].data
    assert ev[-2].type == "error" and err.code == "model_unavailable" and err.recoverable
    assert err.message == "The AI service isn't responding right now. Try again in a minute."


def test_crag_retry_uses_the_crag_model(tmp_data_dir):
    chat_llm = TranslatorLLM(answers=[GOOD])
    crag_llm = counted_llm(tool_msg(("AgentAnswer", GOOD), usage={"input_tokens": 7, "output_tokens": 3}), model_id=BACKUP)
    env, *_ = agent_env(tmp_data_dir, [SEARCH, answer_msg(INVENTED)], [], llm=chat_llm)
    ev = run(env, crag_llm=crag_llm)
    assert ev[-1].data.answer_check.status == "retried"
    assert crag_llm.main.calls == 1 and chat_llm.retry_prompts == []
    turn = [ln for ln in log_lines() if " turn " in ln][-1]
    assert f"crag_model={BACKUP} crag_input_tokens=7 crag_output_tokens=3" in turn


def test_crag_retry_failing_on_both_models_is_partial_with_retry_failed(tmp_data_dir):
    crag_llm = TranslatorLLM(answers=[ModelUnavailable("crag", "a", "b", status_error(503))])
    env, *_ = agent_env(tmp_data_dir, [SEARCH, answer_msg(INVENTED)], [])
    ev = run(env, crag_llm=crag_llm)
    check = ev[-1].data.answer_check
    assert check.status == "partial" and check.reasons == ["unknown_api", "retry_failed"]


def test_runtime_builds_the_chat_and_crag_models_from_the_settings(monkeypatch):
    from core.agent.runtime import runtime_for
    from core.agent.turn import retry_model

    monkeypatch.setenv("OPENROUTER_API_KEY", "YOUR_API_KEY")
    s = replace(get_settings(), llm_crag_model="openai/gpt-4.1-mini", llm_crag_backup="google/gemini-2.5-flash",
                llm_crag_effort="high")
    rt = runtime_for(s)
    crag = rt.crag
    assert (crag.use, crag.main_id, crag.backup_id) == ("crag", "openai/gpt-4.1-mini", "google/gemini-2.5-flash")
    assert crag.main.model_name == "openai/gpt-4.1-mini" and crag.main.reasoning_effort == "high"
    assert crag.backup.model_name == "google/gemini-2.5-flash"
    assert rt.llm.main_id == s.chat_model and rt.llm.backup_id == s.llm_chat_backup
    # a profile change of the backup alone builds another runtime
    assert runtime_for(replace(s, llm_crag_backup="openai/gpt-5-mini")) is not rt
    assert runtime_for(s) is rt
    retry = retry_model(crag, s, 5.0)
    assert retry.main.model_kwargs["timeout"] == 3.0 and retry.backup.model_kwargs["timeout"] == 2.0  # split deadline
    assert retry.backup.reasoning_effort == "high"
    # with a backup: the main has no client retries and a short stall timeout, the backup one retry and the full one
    assert (crag.main.max_retries, crag.main.request_timeout) == (0, min(s.request_timeout, 15.0))
    assert (crag.backup.max_retries, crag.backup.request_timeout) == (1, s.request_timeout)


# ---- evaluation ----------------------------------------------------------------------------------------------------

def test_eval_judge_uses_the_eval_judge_model(monkeypatch, tmp_data_dir):
    from core.eval import runner, simple_rag
    from core.eval.testset import TestItem
    from core.retrieval import Stores

    asked = []

    def fake_use_model(use, settings=None, callbacks=None):
        asked.append(use)
        return FallbackChatModel(main=ScriptedChatModel(script=[AIMessage(content="ans")]), use=use, main_id=use)

    monkeypatch.setattr(simple_rag, "make_use_model", fake_use_model)
    monkeypatch.setattr(runner, "ragas_scorer", lambda llm, emb: asked.append(("scorer", llm.use)) or (
        lambda name, inp: asyncio.sleep(0, 0.5)))
    monkeypatch.setattr(simple_rag, "retrieve_contexts", lambda *a, **k: [])
    s = replace(get_settings(), llm_eval_judge_model="google/gemini-2.5-flash")
    run_ = runner.run_eval({"groups": ["ragas"], "judge_mode": "ragas"}, stores=Stores(None, None), settings=s, embeddings=object(),
                           testset=[TestItem(id="q", question="q?", reference="r")])
    assert asked[:2] == ["eval_answer", "eval_judge"] and ("scorer", "eval_judge") in asked
    assert run_["config"]["judge_model"] == "google/gemini-2.5-flash" and run_["config"]["judge_backup"]


def test_eval_cost_is_priced_by_the_model_that_answered(tmp_data_dir):
    from core.eval import runner
    from core.eval.testset import TestItem
    from core.retrieval import Stores

    usage = {"input_tokens": 1_000_000, "output_tokens": 1_000_000, "total_tokens": 2_000_000}
    llm = FallbackChatModel(main=ScriptedChatModel(script=[status_error(503)]),
                            backup=ScriptedChatModel(script=[AIMessage(content="ans", usage_metadata=usage)]),
                            use="eval_answer", main_id="openai/gpt-5-mini", backup_id="anthropic/claude-haiku-4.5", area="eval")
    import core.eval.simple_rag as sr

    orig = sr.retrieve_contexts
    sr.retrieve_contexts = lambda *a, **k: [sr.Context("c", "s", "l", None, 1.0, "text")]
    try:
        run_ = runner.run_eval({"groups": ["ragas"], "judge_mode": "ragas"}, stores=Stores(None, None), chat_llm=llm,
                               scorer=lambda name, inp: asyncio.sleep(0, 1.0),
                               testset=[TestItem(id="q", question="q?", reference="r")])
    finally:
        sr.retrieve_contexts = orig
    assert run_["rows"][0]["model"] == "anthropic/claude-haiku-4.5"
    assert run_["summary"]["cost_usd"] == pytest.approx(1.00 + 5.00)  # Haiku 4.5 prices, not GPT-5 mini's
    assert any("model_fallback" in ln and "use=eval_answer" in ln for ln in log_lines("eval"))


def test_eval_and_chat_build_the_runtime_the_same_way(monkeypatch):
    """One builder for both: the use's agent and direct-call model (with the given callbacks only), the CRAG model."""
    from langchain_core.callbacks import UsageMetadataCallbackHandler
    from langgraph.checkpoint.memory import InMemorySaver

    from core.agent.runtime import build_runtime

    monkeypatch.setenv("OPENROUTER_API_KEY", "YOUR_API_KEY")
    s = get_settings()
    handler = UsageMetadataCallbackHandler()
    rt = build_runtime("eval_answer", s, checkpointer=InMemorySaver, llm_callbacks=[handler])
    assert (rt.llm.use, rt.llm.main_id) == ("eval_answer", s.llm_eval_answer_model) and rt.llm.callbacks == [handler]
    assert rt.crag.use == "crag" and not rt.crag.callbacks and rt.retry_llm is rt.crag
    assert rt.agent is not None and rt.keyword is not None and rt.records is not None


def test_eval_and_analytics_price_tokens_the_same():
    """One pricing rule: the eval runner and the usage report give the same dollars, for an unknown model id too."""
    from core.analytics import usage
    from core.llm.registry import cost

    for model in ("anthropic/claude-haiku-4.5", "openai/gpt-5-mini-2025-08-07", "vendor/not-in-registry"):
        turn = {"tokens_in": 300_000, "tokens_out": 70_000, "model": model}
        assert usage.turn_cost(turn, "openai/gpt-4.1-mini") == pytest.approx(cost(model, 300_000, 70_000, "openai/gpt-4.1-mini"))
    assert cost("vendor/not-in-registry", 1_000_000, 0, "openai/gpt-4.1-mini") == pytest.approx(0.40)  # priced as the fallback


def test_eval_handler_cost_prices_each_model():
    from langchain_core.callbacks import UsageMetadataCallbackHandler

    from core.eval.runner import _handler_cost

    h = UsageMetadataCallbackHandler()
    h.usage_metadata = {"gemini-2.5-flash": {"input_tokens": 1_000_000, "output_tokens": 0},
                        "openai/gpt-5-mini": {"input_tokens": 0, "output_tokens": 1_000_000}}
    assert _handler_cost(h, "google/gemini-2.5-flash") == pytest.approx(0.30 + 2.00)


# ---- analytics -----------------------------------------------------------------------------------------------------

NOW = datetime(2026, 10, 25, 12, 30, tzinfo=UTC)


def _entries(tmp_path, lines, area="agent"):
    from core.analytics._common import load_entries

    (tmp_path / f"{area}.log").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return load_entries((area,), None, None, tmp_path)[area]


def test_usage_cost_per_model(tmp_path):
    from core.analytics import usage

    agent = _entries(tmp_path, [
        "2026-10-25T09:00:00.000Z INFO  [agent] turn session=a tools=- ms=1 input_tokens=1000000 output_tokens=0 results=0 status=ok model=anthropic/claude-haiku-4.5",
        "2026-10-25T09:01:00.000Z INFO  [agent] turn session=b tools=- ms=1 input_tokens=1000000 output_tokens=0 results=0 status=ok",
        "2026-10-25T09:02:00.000Z INFO  [agent] turn session=c tools=- ms=1 input_tokens=2000000 output_tokens=0 results=0 status=ok model=openai/gpt-5-mini crag_model=anthropic/claude-haiku-4.5 crag_input_tokens=1000000 crag_output_tokens=0",
    ])
    r = usage.usage_report(agent, NOW, "24h", "openai/gpt-4.1-mini")  # lines without model= at the chat model's price
    assert r["totals"]["cost"] == pytest.approx(1.00 + 0.40 + (0.25 + 1.00))
    assert sum(p["cost"] for p in r["points"]) == pytest.approx(r["totals"]["cost"])


def test_usage_cost_prices_each_by_model_part_at_its_own_model(tmp_path):
    """A turn whose agent fell back mid-turn and whose translation ran on another model: each part at its price; a
    part whose model is not known at the answering model's."""
    from core.analytics import usage

    agent = _entries(tmp_path, [
        ("2026-10-25T09:00:00.000Z INFO  [agent] turn session=a tools=- ms=1 input_tokens=3000000 output_tokens=1000000 "
         "results=0 status=ok model=anthropic/claude-haiku-4.5 crag_model=anthropic/claude-haiku-5.5 "
         "crag_input_tokens=1000000 crag_output_tokens=0 by_model=chat|openai/gpt-5-mini|1000000|0,"
         "chat|anthropic/claude-haiku-4.5|0|1000000,crag|anthropic/claude-haiku-5.5|1000000|0,jev|-|1000000|0"),
    ])
    r = usage.usage_report(agent, NOW, "24h", "openai/gpt-4.1-mini")
    assert r["totals"]["cost"] == pytest.approx(0.25 + 5.00 + 0.10 + 1.00)
    assert r["totals"]["tokens_in"] == 3_000_000


def test_a_mid_turn_fallback_counts_each_models_tokens_under_that_model(tmp_data_dir, monkeypatch):
    monkeypatch.setenv("LLM_BACKUP_COOLDOWN_S", "0")
    env, *_ = agent_env(tmp_data_dir, [SEARCH, status_error(503)], [answer_msg(GOOD)])
    ev = run(env)
    usage = ev[-1].data.usage
    assert [(p.use, p.model, p.input_tokens, p.output_tokens) for p in usage.by_model] == \
        [("chat", MAIN, 10, 5), ("chat", BACKUP, 10, 5)]
    assert (usage.input_tokens, usage.output_tokens) == (20, 10) and ev[-1].data.model == BACKUP
    turn = [ln for ln in log_lines() if " turn " in ln][-1]
    assert f"by_model=chat|{MAIN}|10|5,chat|{BACKUP}|10|5" in turn


def test_an_abandoned_crag_retry_still_counts_in_the_turn_line(tmp_data_dir, monkeypatch):
    """The retry misses its deadline and the turn answers without it (the stream does not wait), but the call still
    runs and is paid: the `turn` line is written once it ends and counts its tokens."""
    import threading
    import time

    import core.agent.turn as turn_mod

    monkeypatch.setattr(turn_mod, "_retry_timeout", lambda turn, settings: 0.2)
    release = threading.Event()

    class Slow(ScriptedChatModel):
        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            release.wait(2)
            return super()._generate(messages, stop=stop, run_manager=run_manager, **kwargs)

    crag = FallbackChatModel(main=Slow(script=[tool_msg(("AgentAnswer", GOOD), usage={"input_tokens": 7, "output_tokens": 3})]),
                             use="crag", main_id=BACKUP)
    env, *_ = agent_env(tmp_data_dir, [SEARCH, answer_msg(INVENTED)], [])
    from core.agent.chat import chat

    t0 = time.perf_counter()
    events = list(chat("s1", "Which APIs does checkout use?", None, runtime=replace(env["runtime"], crag=crag),
                       settings=settings()))
    assert time.perf_counter() - t0 < 1.5  # the stream closed without waiting for the abandoned call
    done = events[-1].data
    assert done.answer_check.reasons[-1] == "retry_timeout" and [p.use for p in done.usage.by_model] == ["chat"]
    release.set()  # the retry finishes after the stream ended
    path, turns = get_settings().logs_dir / "agent.log", []
    for _ in range(50):  # the line comes from a background thread; each record is flushed as it is written
        turns = [ln for ln in path.read_text().splitlines() if " turn " in ln] if path.exists() else []
        if turns:
            break
        time.sleep(0.05)
    assert len(turns) == 1
    assert f"crag_model={BACKUP} crag_input_tokens=7 crag_output_tokens=3" in turns[0] and "input_tokens=27 " in turns[0]


def test_runtime_key_covers_timeout_and_cooldown_and_keeps_few_runtimes(monkeypatch):
    import core.agent.runtime as rt

    built: list[tuple] = []
    monkeypatch.setattr(rt, "_chat_runtime", lambda s, *a: built.append(rt.runtime_key(s)) or rt.AgentRuntime(agent=s))
    rt.reset_runtimes()
    try:
        base = get_settings()
        assert rt.runtime_key(replace(base, request_timeout=base.request_timeout + 1)) != rt.runtime_key(base)
        assert rt.runtime_key(replace(base, llm_backup_cooldown_s=base.llm_backup_cooldown_s + 1)) != rt.runtime_key(base)
        first = rt.runtime_for(replace(base, request_timeout=999))
        assert first.agent.request_timeout == 999 and rt.runtime_for(replace(base, request_timeout=999)) is first
        for i in range(rt.MAX_PROFILE_RUNTIMES):
            rt.runtime_for(replace(base, request_timeout=1000 + i))
        assert len(rt._by_key) == rt.MAX_PROFILE_RUNTIMES
        assert rt.runtime_for(replace(base, request_timeout=999)) is not first  # least recently used: evicted, rebuilt
    finally:
        rt.reset_runtimes()


def test_errors_report_counts_fallbacks(tmp_path):
    from core.analytics import errors

    agent = _entries(tmp_path, [
        "2026-10-25T09:00:00.000Z WARN  [agent] model_fallback use=chat main=openai/gpt-5-mini backup=anthropic/claude-haiku-5.5 reason=503",
        "2026-10-25T09:05:00.000Z WARN  [agent] model_fallback use=crag main=a backup=b reason=timeout",
    ])
    ev = _entries(tmp_path, [
        "2026-10-25T10:00:00.000Z WARN  [eval] model_fallback use=eval_judge main=a backup=b reason=429",
        "2026-10-25T10:01:00.000Z WARN  [eval] model_fallback use=eval_judge main=a backup=b reason=429",
    ], area="eval")
    r = errors.errors_report({"agent": agent, "eval": ev}, [], NOW, "24h")
    fb = r["fallbacks"]
    assert fb["count"] == 4 and fb["by_use"][0] == {"use": "eval_judge", "count": 2}
    assert {u["use"] for u in fb["by_use"]} == {"chat", "crag", "eval_judge"}
    assert fb["last_log"] == {"area": "eval", "line": 2}
    assert errors.errors_report({"agent": []}, [], NOW, "24h")["fallbacks"] == {"count": 0, "by_use": [], "last_log": {"area": "agent"}}



# ---- real ChatOpenAI models over a mock transport (no network) -----------------------------------------------------

def _openai_pair(reply_args: dict, name: str):
    """(main, backup) ChatOpenAI models: the main's provider answers 503, the backup returns one `name` tool call."""
    from langchain_openai import ChatOpenAI

    seen: list[dict] = []

    def handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        seen.append(body)
        if body["model"] == MAIN:
            return httpx.Response(503, json={"error": {"message": "down"}})
        msg = {"role": "assistant", "content": None, "tool_calls": [
            {"id": "c1", "type": "function", "function": {"name": name, "arguments": json.dumps(reply_args)}}]}
        return httpx.Response(200, json={"id": "x", "object": "chat.completion", "created": 1, "model": body["model"],
                                         "choices": [{"index": 0, "message": msg, "finish_reason": "tool_calls"}],
                                         "usage": {"prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 7}})

    def make(model: str) -> ChatOpenAI:
        return ChatOpenAI(model=model, api_key="YOUR_API_KEY", base_url="http://localhost:9/v1", max_retries=0,
                          reasoning_effort="low", http_client=httpx.Client(transport=httpx.MockTransport(handler)))

    return make(MAIN), make(BACKUP), seen


def test_openai_direct_call_falls_back_with_tools_bound_to_the_backup():
    main, backup, seen = _openai_pair({"name": "b"}, "Pick")
    llm = FallbackChatModel(main=main, backup=backup, main_id=MAIN, backup_id=BACKUP)
    out = llm.with_structured_output(Pick, method="function_calling", include_raw=True).invoke("pick")
    assert out["parsed"] == Pick(name="b") and out["raw"].usage_metadata["input_tokens"] == 5
    assert [b["model"] for b in seen] == [MAIN, BACKUP]
    assert seen[-1]["tools"][0]["function"]["name"] == "Pick" and seen[-1]["tool_choice"] == "required"
    assert seen[-1]["reasoning_effort"] == "low"


def test_openai_agent_falls_back_and_the_backup_writes_the_structured_answer():
    from langgraph.checkpoint.memory import InMemorySaver

    from core.agent.agent import build_agent

    main, backup, seen = _openai_pair(GOOD, "AgentAnswer")
    agent = build_agent(InMemorySaver(), tools=STUB_TOOLS, model=main, backup=backup, use="chat", settings=settings())
    with use_recorder() as rec:
        out = agent.invoke({"messages": [HumanMessage(content="q")]}, {"configurable": {"thread_id": "t"}})
    assert out["structured_response"].items[0].api_key == "POST /v2/checkout"
    assert rec["agent"] == BACKUP and [b["model"] for b in seen] == [MAIN, BACKUP]
    names = {t["function"]["name"] for t in seen[-1]["tools"]}
    assert {"AgentAnswer", "search_knowledge_base"} <= names  # tools and the answer schema reach the backup


def test_assistant_runtime_uses_the_assistant_model_and_rebuilds_on_change(monkeypatch):
    from core.assistant import assistant as A

    monkeypatch.setenv("OPENROUTER_API_KEY", "YOUR_API_KEY")
    monkeypatch.setattr(A, "default_index", lambda *_: None)
    monkeypatch.setattr(A, "make_tools", lambda index: [])
    A.reset_runtime()
    try:
        rt = A._default_runtime()
        s = get_settings()
        assert (rt["llm"].use, rt["llm"].main_id, rt["llm"].backup_id) == ("assistant", s.llm_assistant_model, s.llm_assistant_backup)
        first = rt["agent"]
        monkeypatch.setenv("LLM_ASSISTANT_MODEL", "openai/gpt-4.1-mini")
        rt = A._default_runtime()
        assert rt["llm"].main_id == "openai/gpt-4.1-mini" and rt["agent"] is not first
    finally:
        A.reset_runtime()


def test_done_model_is_omitted_when_no_model_answered(tmp_data_dir):
    from core.agent.chat import chat

    env, *_ = agent_env(tmp_data_dir, [status_error(503)], [status_error(500)])
    ev = run(env)
    assert "model" not in ev[-1].model_dump(exclude_none=True)["data"]
    blocked = list(chat("s2", "", None, **env, settings=settings()))
    assert blocked[0].type == "error" and "model" not in blocked[-1].model_dump(exclude_none=True)["data"]


def test_ragas_judge_temperature_reaches_the_backup_request():
    """RAGAs sets `temperature` on the judge before scoring; through the wrapper it is still sent (to the backup too)."""
    from langchain_core.prompt_values import StringPromptValue
    from langchain_openai import ChatOpenAI

    from core.eval.ragas_metrics import _import_ragas

    seen: list[dict] = []

    async def handler(req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content)
        seen.append(body)
        if body["model"] == MAIN:
            return httpx.Response(503, json={"error": {"message": "down"}})
        return httpx.Response(200, json={"id": "x", "object": "chat.completion", "created": 1, "model": body["model"],
                                         "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"},
                                                      "finish_reason": "stop"}],
                                         "usage": {"prompt_tokens": 3, "completion_tokens": 1, "total_tokens": 4}})

    def make(model: str) -> ChatOpenAI:
        return ChatOpenAI(model=model, api_key="YOUR_API_KEY", base_url="http://localhost:9/v1", max_retries=0,
                          http_async_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))

    judge = FallbackChatModel(main=make(MAIN), backup=make(BACKUP), use="eval_judge", main_id=MAIN, backup_id=BACKUP,
                              area="eval")
    _m, _sample, LLMWrap, _emb = _import_ragas()
    out = asyncio.run(LLMWrap(judge).agenerate_text(StringPromptValue(text="judge this")))
    assert out.generations[0][0].text == "ok"
    assert [b["model"] for b in seen] == [MAIN, BACKUP] and seen[-1]["temperature"] == pytest.approx(0.01)


# ---- fix round 1: the backup is reached in time; a mid-stream switch drops the main's partial text ------------------

@pytest.fixture
def slow_main_server():
    """A local OpenAI-compatible server (random port): the MAIN model hangs for `hang` seconds, the backup answers at
    once (a tool call with `tool_args` when tools are sent, else plain text)."""
    import threading
    import time
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    state = {"hang": 4.0, "tool_args": GOOD, "models": []}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):  # quiet
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            state["models"].append(body["model"])
            if body["model"] == MAIN:
                time.sleep(state["hang"])
            if body.get("tools"):
                name = body["tools"][0]["function"]["name"]
                msg = {"role": "assistant", "content": None, "tool_calls": [{"id": "c1", "type": "function", "function": {
                    "name": name, "arguments": json.dumps(state["tool_args"])}}]}
            else:
                msg = {"role": "assistant", "content": "backup answer"}
            data = json.dumps({"id": "x", "object": "chat.completion", "created": 1, "model": body["model"],
                               "choices": [{"index": 0, "message": msg, "finish_reason": "stop"}],
                               "usage": {"prompt_tokens": 3, "completion_tokens": 1, "total_tokens": 4}}).encode()
            try:
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            except OSError:  # the client gave up (timeout): fine
                pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    state["url"] = f"http://127.0.0.1:{server.server_address[1]}/v1"
    yield state
    server.shutdown()
    server.server_close()


def _local(state, **kw):
    return replace(get_settings(), openrouter_api_key="YOUR_API_KEY", openrouter_base_url=state["url"], force_ipv4=False,
                   chat_model=MAIN, llm_chat_backup=BACKUP, llm_crag_model=MAIN, llm_crag_backup=BACKUP, **kw)


def test_a_hung_main_reaches_the_backup_within_the_answer_budget(slow_main_server):
    import time

    from core.agent.model import make_use_model

    s = _local(slow_main_server, request_timeout=1.0)  # the main gives up after 1 s, no client retries
    llm = make_use_model("chat", s)
    t0 = time.perf_counter()
    out = llm.invoke("hi")
    took = time.perf_counter() - t0
    assert out.content == "backup answer" and took < 3.0 < s.answer_time_budget_s
    assert slow_main_server["models"] == [MAIN, BACKUP]  # one main try (no retry), then the backup


def test_the_crag_retry_reaches_the_backup_within_its_deadline(slow_main_server, tmp_data_dir, monkeypatch):
    import core.agent.turn as turn_mod
    from core.agent.model import make_use_model

    monkeypatch.setattr(turn_mod, "RETRY_SECONDS", 0)
    monkeypatch.setattr(turn_mod, "MIN_RETRY_TIMEOUT_S", 1.0)
    s = _local(slow_main_server, answer_time_budget_s=3)  # the retry gets ~3 s: ~2 s main, the rest the backup
    env, *_ = agent_env(tmp_data_dir, [SEARCH, answer_msg(INVENTED)], [])
    from core.agent.chat import chat

    env["runtime"] = replace(env["runtime"], crag=make_use_model("crag", s))
    ev = list(chat("s1", "Which APIs does checkout use?", None, **env, settings=s))
    check = ev[-1].data.answer_check
    assert check.status == "retried" and check.attempts == 2
    assert slow_main_server["models"] == [MAIN, BACKUP]
    assert any("model_fallback" in ln and "use=crag" in ln and "reason=timeout" in ln for ln in log_lines())


class HalfStreamModel(ScriptedChatModel):
    """Streams a first chunk, then the provider fails mid-stream."""

    def _stream(self, messages, stop=None, run_manager=None, **kwargs):
        from langchain_core.messages import AIMessageChunk
        from langchain_core.outputs import ChatGenerationChunk

        self.calls += 1
        chunk = ChatGenerationChunk(message=AIMessageChunk(content="PARTIAL MAIN TEXT "))
        if run_manager:
            run_manager.on_llm_new_token(chunk.text, chunk=chunk)
        yield chunk
        raise status_error(503)


def test_a_mid_stream_switch_drops_the_main_partial_text(tmp_data_dir):
    from langgraph.checkpoint.memory import InMemorySaver

    from core.agent.agent import build_agent

    env, *_ = make_env(tmp_data_dir, [AIMessage(content="unused")])
    main, backup = HalfStreamModel(script=[AIMessage(content="x")]), ScriptedChatModel(script=[AIMessage(content="Backup says hi.")])
    env["runtime"] = replace(env["runtime"], agent=build_agent(InMemorySaver(), tools=STUB_TOOLS, model=main, backup=backup,
                                                               use="chat", settings=settings()))
    ev = run(env)
    text = "".join(e.data.text for e in ev if e.type == "token")
    assert "Backup says hi." in text and "PARTIAL" not in text and ev[-1].data.model == BACKUP


def test_assistant_mid_stream_switch_says_so_and_drops_the_main_text(monkeypatch):
    from langgraph.checkpoint.memory import InMemorySaver

    from core.assistant import assistant as A

    class NamedHalf(HalfStreamModel):
        model_name: str = MAIN

    class NamedBackup(ScriptedChatModel):
        model_name: str = "anthropic/claude-haiku-5.5"

    s = replace(get_settings(), llm_assistant_model=MAIN, llm_assistant_backup=BACKUP)
    agent = A.build_assistant_agent(InMemorySaver(), [], NamedHalf(script=[AIMessage(content="x")]),
                                    backup=NamedBackup(script=[AIMessage(content="Backup here.")]), settings=s)
    ev = list(A.chat("a1", "What does the evaluation module measure?", None, agent=agent, llm=None, settings=s))
    labels = [e.data.label for e in ev if e.type == "status"]
    text = "".join(e.data.text for e in ev if e.type == "token")
    assert "Switched to backup model" in labels and "PARTIAL" not in text and "Backup here." in text
    assert ev[-1].data.model == BACKUP


def test_assistant_streams_the_main_again_when_it_recovers_in_a_later_step(monkeypatch):
    """No sticky fallback: the main fails at step 1 (the backup asks for a tool), the main answers step 2 and its
    text is streamed, so the answer is not empty."""
    monkeypatch.setenv("LLM_BACKUP_COOLDOWN_S", "0")
    from langchain_core.tools import tool
    from langgraph.checkpoint.memory import InMemorySaver

    from core.assistant import assistant as A

    @tool
    def look_up(query: str) -> dict:
        """Look something up."""
        return {"found": query}

    class FailsOnceThenAnswers(HalfStreamModel):
        model_name: str = MAIN

        def _stream(self, messages, stop=None, run_manager=None, **kwargs):
            if self.calls == 0:
                yield from HalfStreamModel._stream(self, messages, stop, run_manager, **kwargs)
                return
            yield from ScriptedChatModel._stream(self, messages, stop, run_manager, **kwargs)

    class NamedBackup(ScriptedChatModel):
        model_name: str = BACKUP

    s = replace(get_settings(), llm_assistant_model=MAIN, llm_assistant_backup=BACKUP)
    main = FailsOnceThenAnswers(script=[AIMessage(content="unused"), AIMessage(content="Main recovered answer.")])
    backup = NamedBackup(script=[tool_msg(("look_up", {"query": "evaluation"}))])
    agent = A.build_assistant_agent(InMemorySaver(), [look_up], main, backup=backup, settings=s)
    ev = list(A.chat("a2", "What does the evaluation module measure?", None, agent=agent, llm=None, settings=s))
    text = "".join(e.data.text for e in ev if e.type == "token")
    assert "PARTIAL" not in text and "Main recovered answer." in text
    assert main.calls == 2 and backup.calls == 1
    assert ev[-1].type == "done" and ev[-1].data.follow_ups


def test_split_retry_time_gives_the_main_about_two_thirds(monkeypatch):
    import core.agent.turn as turn_mod

    monkeypatch.setattr(turn_mod, "MIN_RETRY_TIMEOUT_S", 4.0)
    assert turn_mod.split_retry_time(30.0) == (20.0, 10.0)
    assert turn_mod.split_retry_time(4.5) == (2.5, 2.0)  # the backup keeps at least MIN_RETRY_TIMEOUT_S / 2
    assert turn_mod.split_retry_time(3.0) == (2.0, 2.0)  # both floored (the deadline still ends the call)
