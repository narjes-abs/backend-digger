"""jev: the model option that lets a small picker LLM choose the concrete model (no real network: the picker is faked)."""

from dataclasses import replace

import pytest

from core.config import get_settings
from core.llm import jev
from core.llm import registry as REG
from core.profiles import schema

GPT, HAIKU = "openai/gpt-5-mini", "anthropic/claude-haiku-5.5"


def jev_settings(use="chat", **kw):
    model_key, backup_key, _ = REG.setting_keys(use)
    return replace(get_settings(), **{model_key: "jev", backup_key: GPT, **kw})


def picker_of(reply, seen=None):
    def pick(prompt):
        if seen is not None:
            seen.append(prompt)
        if isinstance(reply, Exception):
            raise reply
        return reply
    return pick


def test_the_default_pickers_call_counts_in_the_turn_usage(monkeypatch):
    """The picker is a paid call of the turn: its tokens go to the turn's recorder under the picker model."""
    from fakes import ScriptedChatModel
    from langchain_core.messages import AIMessage

    import core.agent.model as model_mod
    from core.llm.policy import tokens_of, use_recorder

    reply = AIMessage(content=HAIKU, usage_metadata={"input_tokens": 300, "output_tokens": 4, "total_tokens": 304})
    monkeypatch.setattr(model_mod, "make_chat_model", lambda *a, **k: ScriptedChatModel(script=[reply]))
    with use_recorder() as rec:
        assert jev.choose(jev_settings(), "chat", "q") == HAIKU
    assert tokens_of(rec) == [("jev", jev.PICKER_MODEL, 300, 4)]


def test_resolve_picks_a_valid_model_and_stores_it_with_the_jev_prefix():
    seen: list[str] = []
    s = jev.resolve(jev_settings(), "chat", "who owns checkout?", picker=picker_of(f"`{HAIKU}`\n", seen))
    assert s.chat_model == f"jev/{HAIKU}"
    assert REG.price(s.chat_model) == REG.price(HAIKU)
    assert "chat" in seen[0] and "low" in seen[0] and "who owns checkout?" in seen[0]
    assert all(m.id in seen[0] for m in REG.MODELS)


def test_resolve_leaves_a_concrete_model_alone():
    base = replace(get_settings(), chat_model=GPT)
    assert jev.resolve(base, "chat", picker=picker_of(HAIKU)) is base


@pytest.mark.parametrize("reply", ["gpt-9000", "", f"{GPT} or {HAIKU}", RuntimeError("down")])
def test_invalid_output_or_failure_falls_back_to_the_use_default(reply):
    s = jev.resolve(jev_settings("crag"), "crag", "q", picker=picker_of(reply))
    assert s.llm_crag_model == f"jev/{REG.USE_BY_KEY['crag'].model}"


def test_price_and_lookup_strip_jev():
    assert REG.lookup(f"jev/{GPT}") is REG.BY_ID[GPT]
    assert REG.price("jev/google/gemini-2.5-flash") == (0.30, 2.50)
    assert REG.strip_jev("jev") == "jev"
    assert REG.strip_jev(None) == ""


def test_backup_differs_from_the_selected_model():
    s = jev.resolve(jev_settings(llm_chat_backup=GPT), "chat", picker=picker_of(GPT))
    assert REG.strip_jev(s.chat_model) == GPT and s.llm_chat_backup != GPT
    s = jev.resolve(jev_settings(llm_chat_backup="jev"), "chat", picker=picker_of(GPT))
    assert s.llm_chat_backup == REG.other_than(GPT)
    s = jev.resolve(jev_settings(llm_chat_backup=GPT), "chat", picker=picker_of(HAIKU))
    assert s.llm_chat_backup == GPT


def test_eval_uses_pick_once_per_run_with_a_cache():
    calls: list[str] = []

    def pick(prompt):
        calls.append(prompt)
        return HAIKU if len(calls) == 1 else GPT

    cache: dict[str, str] = {}
    s = jev_settings("eval_answer")
    first = jev.resolve(s, "eval_answer", picker=pick, cache=cache)
    second = jev.resolve(s, "eval_answer", picker=pick, cache=cache)
    assert first.llm_eval_answer_model == second.llm_eval_answer_model == f"jev/{HAIKU}"
    assert len(calls) == 1
    # without a cache (chat, crag, assistant) every question is picked again
    assert jev.resolve(s, "eval_answer", picker=pick).llm_eval_answer_model == f"jev/{GPT}"


def test_models_payload_and_profile_options_offer_jev_but_not_as_a_backup():
    payload = {m["id"]: m for m in REG.models_payload()}
    assert payload["jev"]["price_in"] is None and payload["jev"]["price_out"] is None
    model, backup, _ = REG.setting_keys("chat")
    settings = {s["key"]: s for step in schema.STEPS for s in step["settings"]}
    assert "jev" in {o["value"] for o in settings[model]["options"]}
    assert "jev" not in {o["value"] for o in settings[backup]["options"]}
    assert any("jev (picks per use)" == o["label"] for o in settings[model]["options"])


def test_make_chat_model_runs_the_concrete_model_and_refuses_bare_jev():
    from core.agent.model import ChatModelError, make_chat_model

    s = replace(get_settings(), openrouter_api_key="test-key")
    assert make_chat_model(s, model=f"jev/{GPT}").model_name == GPT
    with pytest.raises(ChatModelError):
        make_chat_model(s, model="jev")
