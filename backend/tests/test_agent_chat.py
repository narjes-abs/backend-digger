from dataclasses import replace

import httpx
from fakes import TranslatorLLM, make_env, tool_msg
from langchain_core.messages import AIMessage, HumanMessage

from core.agent import results as R
from core.agent.chat import CONTEXT_MARK, chat, make_follow_ups
from core.contracts.chat_events import ChatEventAdapter

ANSWER = "Checkout uses POST /v2/checkout (acme-openapi.json)."


def run(env, message="Which APIs does checkout use?", session="s1", focus_id=None):
    events = list(chat(session, message, focus_id, **env))
    for i, e in enumerate(events):  # every event is valid against the contract models, seq counts up from 0
        ChatEventAdapter.validate_python(e.model_dump(mode="json", exclude_none=True))
        assert e.seq == i and e.session_id == session and e.v == 1
    assert events[-1].type == "done" and [e.type for e in events].count("done") == 1
    return events


def types(events):
    return [e.type for e in events]


def test_normal_question_with_tool_call(tmp_data_dir):
    env, _model, _ = make_env(tmp_data_dir, [tool_msg(("search_knowledge_base", {"query": "checkout"})), AIMessage(content=ANSWER)])
    ev = run(env)
    t = types(ev)
    # order: status, status, calling_tool, tool_call, tool_result, sources, results, writing, tokens, done
    assert t[:5] == ["status", "status", "status", "tool_call", "tool_result"]
    assert [e.data.stage for e in ev if e.type == "status"] == ["retrieving", "thinking", "calling_tool", "thinking", "writing"]
    assert [e.data.step for e in ev if e.type == "status"] == ["understand", "search", "search", "compare", "write"]
    assert t[5:8] == ["source"] * 3 and set(t[8:11]) == {"result"} and t[11] == "status"
    assert t.index("tool_call") < t.index("tool_result") < t.index("result") < t.index("token")
    call = next(e for e in ev if e.type == "tool_call")
    res = next(e for e in ev if e.type == "tool_result")
    assert res.data.call_id == call.data.call_id and res.data.name == "search_knowledge_base" and res.data.ok and res.data.ms >= 0
    # a free-text reply is sent as written, minus file names (sources come from the results)
    assert "".join(e.data.text for e in ev if e.type == "token") == "Checkout uses POST /v2/checkout."
    done = ev[-1].data
    assert done.usage.input_tokens == 20 and done.usage.output_tokens == 10
    assert 2 <= len(done.follow_ups) <= 3
    assert [c.source for c in done.coverage] == ["acme-openapi.json"]  # indexed docs only, with indexed_at
    results = [e.data for e in ev if e.type == "result"]
    assert [(r.api_key, r.group) for r in results] == [
        ("POST /v2/checkout", "swagger_postman"), ("POST /v2/checkout", "docs"), ("GET /v2/payments/cards", "docs")]
    spec, doc, cards = results
    assert spec.title == "Checkout a cart" and spec.method == "POST" and spec.path == "/v2/checkout"
    assert [r.status for r in spec.responses] == [201, 402] and spec.evidence[0].kind == "spec"
    assert doc.team == "Storefront" and doc.platforms == ["web", "mobile"] and doc.request is None and doc.responses is None
    assert cards.status == "deprecated" and doc.status == "active"
    assert len({r.id for r in results}) == 3 and spec.score == 0.9
    assert all("weak" not in r.match_reason for r in results)  # the weak faq hit gave a source but no result
    assert any(e.type == "source" and e.data.title == "faq.md" for e in ev)


def test_greeting_without_tool(tmp_data_dir):
    env, _model, _ = make_env(tmp_data_dir, [AIMessage(content="Hello! Ask me about backend APIs.")])
    ev = run(env, "hi")
    assert types(ev)[:2] == ["status", "status"] and "tool_call" not in types(ev) and "result" not in types(ev)
    assert [e.data.stage for e in ev if e.type == "status"] == ["retrieving", "thinking", "writing"]
    assert ev[-1].data.coverage is None and len(ev[-1].data.follow_ups) >= 2


def test_guard_block_never_reaches_the_agent(tmp_data_dir):
    env, model, _ = make_env(tmp_data_dir, [AIMessage(content="never")])
    ev = run(env, "   ")
    assert types(ev) == ["error", "done"]
    assert ev[0].data.code == "empty" and ev[0].data.recoverable and model.calls == 0
    assert ev[1].data.follow_ups is None


def test_tool_reporting_failure_keeps_answering(tmp_data_dir):
    env, _model, _ = make_env(tmp_data_dir, [tool_msg(("who_owns", {"api_or_topic": "x"})), AIMessage(content="I could not find the owner.")])
    ev = run(env, "Who owns x?")
    res = next(e for e in ev if e.type == "tool_result")
    assert res.data.ok is False and "offline" in res.data.result["error"]
    assert "result" not in types(ev) and "error" not in types(ev) and "token" in types(ev)


def test_crashing_tool_becomes_error_then_done(tmp_data_dir):
    env, *_ = make_env(tmp_data_dir, [tool_msg(("broken_tool", {"x": "1"})), AIMessage(content="unreachable")])
    ev = run(env)
    assert types(ev)[-2:] == ["error", "done"]
    assert ev[-2].data.code == "internal_error" and ev[-2].data.recoverable and "boom" not in ev[-2].data.message


def test_model_connection_error_is_friendly(tmp_data_dir):
    env, *_ = make_env(tmp_data_dir, [httpx.ConnectError("no route")])
    ev = run(env)
    assert types(ev)[-2:] == ["error", "done"] and ev[-2].data.code == "model_unavailable"
    assert "no route" not in ev[-2].data.message


def test_missing_model_config_is_an_error_event(monkeypatch):
    import core.agent.chat as chat_mod
    from core.agent.model import ChatModelError

    built = []

    def no_key(*_a):
        built.append(1)
        raise ChatModelError("no key")

    monkeypatch.setattr(chat_mod, "default_runtime", no_key)
    monkeypatch.setattr(chat_mod, "runtime_for", no_key)
    ev = list(chat("s", "Which APIs exist?"))
    assert types(ev) == ["error", "done"] and ev[0].data.code == "not_configured" and not ev[0].data.recoverable
    assert built == [1]


def test_focus_id_adds_context_and_keeps_other_results(tmp_data_dir):
    env, _model, agent = make_env(tmp_data_dir, [
        tool_msg(("search_knowledge_base", {"query": "checkout"})), AIMessage(content=ANSWER), AIMessage(content="It returns 201.")])
    first = run(env)
    spec = next(e.data for e in first if e.type == "result")
    run(env, "What does it return?", focus_id=spec.id)
    humans = [m for m in agent.get_state({"configurable": {"thread_id": "s1"}}).values["messages"] if isinstance(m, HumanMessage)]
    assert len(humans) == 2 and CONTEXT_MARK not in humans[0].content
    focus_text = humans[1].content.split(CONTEXT_MARK)[1]
    assert f"result {spec.id}: POST /v2/checkout" in focus_text and "keep all results" in focus_text
    assert "GET /v2/payments/cards (docs)" in focus_text  # the other results stay in view


def test_unknown_focus_id_does_not_break(tmp_data_dir):
    env, *_ = make_env(tmp_data_dir, [AIMessage(content="Fine.")])
    ev = run(env, "Tell me more", session="s-new", focus_id="r_nope")
    assert "error" not in types(ev)


def test_followup_is_rewritten_and_broad_question_is_split(tmp_data_dir):
    llm = TranslatorLLM(rewrite="Which of the checkout APIs are deprecated?", queries=["deprecated checkout APIs", "owners of checkout"])
    env, _model, agent = make_env(tmp_data_dir, [AIMessage(content="One."), AIMessage(content="Two.")], llm=llm)
    run(env, "Which APIs does checkout use?", session="s2")
    run(env, "and which of them are deprecated and who owns each of them?", session="s2")
    humans = [m.content for m in agent.get_state({"configurable": {"thread_id": "s2"}}).values["messages"] if isinstance(m, HumanMessage)]
    assert CONTEXT_MARK not in humans[0]  # first turn: nothing to add
    assert "Standalone question: Which of the checkout APIs are deprecated?" in humans[1]
    assert "deprecated checkout APIs | owners of checkout" in humans[1]
    assert humans[1].startswith("and which of them are deprecated")  # the user's own words stay first


def test_follow_ups_fallback_gives_two_or_three():
    class Failing:
        def with_structured_output(self, _):
            raise NotImplementedError

    assert 2 <= len(make_follow_ups(Failing(), "q", "an answer", [])) <= 3
    assert 2 <= len(make_follow_ups(None, "q", "an answer", [])) <= 3


def test_suggested_result_only_with_enough_info_and_proposal(tmp_data_dir):
    env, *_ = make_env(tmp_data_dir, [tool_msg(("suggest_missing_api", {"feature": "gift cards at checkout", "proposed_endpoint": "POST /v2/gift-cards"})),
                                       AIMessage(content="Suggestion: POST /v2/gift-cards.")])
    ev = run(env, "Which APIs would gift cards at checkout need?")
    results = [e.data for e in ev if e.type == "result"]
    near, suggested = results[0], results[-1]
    assert suggested.group == "suggested" and suggested.api_key == "POST /v2/gift-cards" and suggested.suggestion.enough_info
    assert suggested.suggestion.near == [near.id] and "not an existing API" in suggested.match_reason


def test_result_ids_are_stable_and_spec_parser_reads_only_stated_fields():
    assert R.result_id("docs", "GET /a") == R.result_id("docs", "GET /a") != R.result_id("swagger_postman", "GET /a")
    req, resp = R.parse_spec("paths./x\npost.parameters[0].name: Idempotency-Key\npost.parameters[0].in: header\n"
                             "post.parameters[0].required: true\npost.parameters[1].name: page\npost.parameters[1].in: query\n"
                             "post.requestBody.content.application/json.schema.type: object\npost.responses.201.description: Created")
    assert [(h.name, h.required) for h in req.headers] == [("Idempotency-Key", True)]
    assert req.query[0].name == "page" and req.body.content_type == "application/json" and resp[0].status == 201
    assert R.parse_spec("just prose about an API") == (None, None)


def test_log_line_per_turn(tmp_data_dir, monkeypatch):
    monkeypatch.setenv("LOGS_DIR", str(tmp_data_dir / "logs"))
    from core.logs import reset_loggers

    reset_loggers()
    env, *_ = make_env(tmp_data_dir, [tool_msg(("search_knowledge_base", {"query": "c"})), AIMessage(content="ok")])
    run(env, session="s-log")
    reset_loggers()
    line = [ln for ln in (tmp_data_dir / "logs" / "agent.log").read_text().splitlines() if " turn " in ln][-1]
    assert "session=s-log" in line and "tools=search_knowledge_base" in line and "input_tokens=20" in line and "status=ok" in line


def test_a_client_that_leaves_mid_answer_still_gets_a_turn_line(tmp_data_dir, monkeypatch):
    """Closing the stream (the client went away) writes the `turn` line once, with what was spent so far."""
    monkeypatch.setenv("LOGS_DIR", str(tmp_data_dir / "logs"))
    from core.logs import reset_loggers

    reset_loggers()
    env, *_ = make_env(tmp_data_dir, [tool_msg(("search_knowledge_base", {"query": "c"})), AIMessage(content="ok")])
    stream = chat("s-gone", "Which APIs does checkout use?", None, **env)
    for ev in stream:
        if ev.type == "tool_result":
            break
    stream.close()
    reset_loggers()
    lines = [ln for ln in (tmp_data_dir / "logs" / "agent.log").read_text().splitlines() if " turn " in ln]
    assert len(lines) == 1 and "session=s-gone" in lines[0] and "status=cancelled" in lines[0]
    assert "input_tokens=10 " in lines[0]


def test_runaway_tool_loop_is_cut_to_one_round_and_still_answers(tmp_data_dir):
    from fakes import AnswerLLM

    llm = AnswerLLM()
    # the model never stops asking for tools (the last scripted message repeats): the answer step drops the stray call
    env, _model, _ = make_env(tmp_data_dir, [tool_msg(("search_knowledge_base", {"query": "checkout"}))], llm=llm)
    ev = run(env)
    assert "error" not in types(ev)
    ran = [e for e in ev if e.type == "tool_result" and e.data.ok]
    assert len(ran) == 1  # one round only; the repeated search never runs
    assert "".join(e.data.text for e in ev if e.type == "token").startswith("Best effort answer")
    assert "Search results" in llm.seen[0][1].content and "POST /v2/checkout" in llm.seen[0][1].content
    assert any(e.type == "result" for e in ev) and len(ev[-1].data.follow_ups) >= 2


def test_fallback_without_a_model_lists_the_found_apis(tmp_data_dir):
    env, *_ = make_env(tmp_data_dir, [tool_msg(("search_knowledge_base", {"query": "checkout"}))])
    env["runtime"] = replace(env["runtime"], llm=None)
    ev = run(env)
    text = "".join(e.data.text for e in ev if e.type == "token")
    assert "error" not in types(ev) and "POST /v2/checkout" in text


def _agent(model, max_tool_calls=None, tools=None):
    from fakes import STUB_TOOLS
    from langgraph.checkpoint.memory import InMemorySaver

    from core.agent.agent import build_agent

    return build_agent(InMemorySaver(), tools=tools or STUB_TOOLS, model=model, max_tool_calls=max_tool_calls)


def _invoke(agent):
    return agent.invoke({"messages": [HumanMessage(content="q")]}, {"configurable": {"thread_id": "t"}})


ANSWER_CALL = ("AgentAnswer", {"kind": "no_answer", "headline": "Nothing found."})


def test_requested_calls_are_capped_to_the_setting(tmp_data_dir):
    from fakes import ScriptedChatModel

    model = ScriptedChatModel(script=[tool_msg(("search_knowledge_base", {"query": "a"}), ("search_knowledge_base", {"query": "b"}),
                                               ("search_knowledge_base", {"query": "c"})), tool_msg(ANSWER_CALL)])
    out = _invoke(_agent(model, max_tool_calls=2))
    search_msgs = [m for m in out["messages"] if m.type == "tool" and m.name == "search_knowledge_base"]
    assert len(search_msgs) == 2 and all(m.status != "error" for m in search_msgs)
    first_ai = next(m for m in out["messages"] if m.type == "ai")
    assert len(first_ai.tool_calls) == 2  # the third call is gone from the reply, so the history stays valid
    assert out["structured_response"] is not None and model.calls == 2


def test_one_pick_then_answer_only_offering(tmp_data_dir):
    from fakes import ScriptedChatModel

    model = ScriptedChatModel(script=[tool_msg(("search_knowledge_base", {"query": "a"})), tool_msg(ANSWER_CALL)])
    out = _invoke(_agent(model))
    assert model.calls == 2  # exactly one pick and one answer
    pick, answer = model.bound
    assert "search_knowledge_base" in pick[0] and "AgentAnswer" in pick[0]
    assert answer[0] == ["AgentAnswer"] and answer[1] == "any"  # nothing but the answer, tool use forced
    assert out["structured_response"].headline == "Nothing found."


def test_parallel_tools_run_in_one_step_and_the_answer_sees_all_results(tmp_data_dir):
    from fakes import ScriptedChatModel

    model = ScriptedChatModel(script=[tool_msg(("search_knowledge_base", {"query": "a"}), ("find_api", {"method_or_path": "POST /x"})),
                                      tool_msg(ANSWER_CALL)])
    out = _invoke(_agent(model))
    assert model.calls == 2
    assert {m.name for m in model.seen[1] if m.type == "tool"} == {"search_knowledge_base", "find_api"}
    assert sum(1 for m in out["messages"] if m.type == "ai" and m.tool_calls) == 2  # the pick and the answer call


def test_direct_answer_without_tools(tmp_data_dir):
    from fakes import ScriptedChatModel

    model = ScriptedChatModel(script=[tool_msg(("AgentAnswer", {"kind": "unrelated", "headline": "I can only help with your backend APIs."}))])
    out = _invoke(_agent(model))
    assert model.calls == 1 and not [m for m in out["messages"] if m.type == "tool" and m.name != "AgentAnswer"]
    assert out["structured_response"].kind == "unrelated"


def test_answer_call_with_searches_in_the_same_reply_keeps_only_the_answer(tmp_data_dir):
    from fakes import ScriptedChatModel

    model = ScriptedChatModel(script=[tool_msg(("search_knowledge_base", {"query": "a"}), ANSWER_CALL)])
    out = _invoke(_agent(model))
    assert model.calls == 1 and not [m for m in out["messages"] if m.name == "search_knowledge_base"]
    assert out["structured_response"] is not None


def test_repeated_answer_calls_keep_every_reply_matched(tmp_data_dir):
    """LangChain answers a second structured answer in the same reply with an error message; the cap must not drop
    that call, or the history holds a tool reply without a call and the provider rejects every later turn."""
    from fakes import ScriptedChatModel
    from langchain_core.messages import AIMessage

    twice = AIMessage(content="", tool_calls=[{"name": "AgentAnswer", "args": ANSWER_CALL[1], "id": "a1"},
                                              {"name": "AgentAnswer", "args": ANSWER_CALL[1], "id": "a2"}])
    model = ScriptedChatModel(script=[twice, tool_msg(ANSWER_CALL)])
    out = _invoke(_agent(model))
    for seen in model.seen:
        calls = {c["id"] for m in seen if m.type == "ai" for c in m.tool_calls}
        assert all(m.tool_call_id in calls for m in seen if m.type == "tool")  # no orphaned tool reply
    assert out["structured_response"] is not None


def test_scripted_pick_tools_answer_makes_exactly_two_model_calls(tmp_data_dir):
    """Offline drive of the built agent through pick -> parallel tools -> answer."""
    from fakes import ScriptedChatModel

    model = ScriptedChatModel(script=[tool_msg(("search_knowledge_base", {"query": "checkout"}), ("who_owns", {"api_or_topic": "checkout"})),
                                      tool_msg(("AgentAnswer", {"kind": "question", "headline": "Checkout is owned by Storefront."}))])
    out = _invoke(_agent(model))
    assert model.calls == 2 and out["structured_response"].kind == "question"


def test_assistant_agent_keeps_its_tool_loop(tmp_data_dir):
    """The dev assistant is not one-round: it may search again after seeing results, and is offered its tools every step."""
    from fakes import ScriptedChatModel
    from langchain_core.tools import tool
    from langgraph.checkpoint.memory import InMemorySaver

    from core.assistant import assistant as A

    @tool("look_up")
    def look_up(q: str) -> dict:
        """Look up."""
        return {"ok": True, "q": q}

    model = ScriptedChatModel(script=[tool_msg(("look_up", {"q": "a"})), tool_msg(("look_up", {"q": "b"})), AIMessage(content="Done.")])
    agent = A.build_assistant_agent(InMemorySaver(), [look_up], model)
    out = _invoke(agent)
    assert model.calls == 3 and sum(1 for m in out["messages"] if m.type == "tool") == 2
    assert all(names == ["look_up"] for names, _ in model.bound)
