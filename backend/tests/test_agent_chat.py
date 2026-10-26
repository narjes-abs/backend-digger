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
    assert [e.data.stage for e in ev if e.type == "status"] == ["retrieving", "thinking", "calling_tool", "writing"]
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

    chat_mod.reset_runtime()
    monkeypatch.setattr(chat_mod, "_default_runtime", lambda: (_ for _ in ()).throw(ChatModelError("no key")))
    ev = list(chat("s", "Which APIs exist?"))
    assert types(ev) == ["error", "done"] and ev[0].data.code == "not_configured" and not ev[0].data.recoverable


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


def test_runaway_tool_loop_is_capped_and_still_answers(tmp_data_dir):
    from fakes import AnswerLLM

    llm = AnswerLLM()
    # the model never stops asking for tools (the last scripted message repeats)
    env, _model, _ = make_env(tmp_data_dir, [tool_msg(("search_knowledge_base", {"query": "checkout"}))], llm=llm)
    ev = run(env)
    assert "error" not in types(ev)
    assert types(ev).count("tool_call") <= 8  # 4 allowed; further calls are blocked, then the safety net ends it
    ran = [e for e in ev if e.type == "tool_result" and e.data.ok]
    assert len(ran) == 4  # exactly the budget ran; the rest were blocked by the limit middleware
    assert "".join(e.data.text for e in ev if e.type == "token").startswith("Best effort answer")
    assert "Search results" in llm.seen[0][1].content and "POST /v2/checkout" in llm.seen[0][1].content
    assert any(e.type == "result" for e in ev) and len(ev[-1].data.follow_ups) >= 2


def test_fallback_without_a_model_lists_the_found_apis(tmp_data_dir):
    env, *_ = make_env(tmp_data_dir, [tool_msg(("search_knowledge_base", {"query": "checkout"}))])
    env["llm"] = None
    ev = run(env)
    text = "".join(e.data.text for e in ev if e.type == "token")
    assert "error" not in types(ev) and "POST /v2/checkout" in text


def test_tool_budget_follows_the_setting(tmp_data_dir):
    from fakes import STUB_TOOLS, ScriptedChatModel
    from langgraph.checkpoint.memory import InMemorySaver

    from core.agent.agent import build_agent

    model = ScriptedChatModel(script=[tool_msg(("search_knowledge_base", {"query": "a"}), ("search_knowledge_base", {"query": "b"}),
                                               ("search_knowledge_base", {"query": "c"})), AIMessage(content="Done.")])
    agent = build_agent(InMemorySaver(), tools=STUB_TOOLS, model=model, max_tool_calls=2)
    out = agent.invoke({"messages": [HumanMessage(content="q")]}, {"configurable": {"thread_id": "t"}})
    tool_msgs = [m for m in out["messages"] if m.type == "tool"]
    assert sum(1 for m in tool_msgs if m.status != "error") == 2 and any("limit" in str(m.content).lower() for m in tool_msgs)


def test_structured_answer_is_not_counted_by_the_tool_limit(tmp_data_dir):
    """Pins RealToolLimit (a private LangChain hook): N real searches run, the N+1th is blocked, the AgentAnswer call
    still arrives and gets exactly one tool reply."""
    from collections import Counter

    from fakes import STUB_TOOLS, ScriptedChatModel
    from langgraph.checkpoint.memory import InMemorySaver

    from core.agent.agent import build_agent

    script = [tool_msg(("search_knowledge_base", {"query": str(i)})) for i in range(3)]
    script.append(tool_msg(("AgentAnswer", {"kind": "no_answer", "headline": "Nothing found."})))
    for i, msg in enumerate(script):
        msg.tool_calls[0]["id"] = f"c{i}"
    agent = build_agent(InMemorySaver(), tools=STUB_TOOLS, model=ScriptedChatModel(script=script), max_tool_calls=2)
    out = agent.invoke({"messages": [HumanMessage(content="q")]}, {"configurable": {"thread_id": "t"}})
    tool_msgs = [m for m in out["messages"] if m.type == "tool"]
    assert sum(1 for m in tool_msgs if m.status != "error" and m.name != "AgentAnswer") == 2
    assert any(m.tool_call_id == "c2" and m.status == "error" for m in tool_msgs)  # the third search was blocked
    assert out.get("structured_response") is not None
    assert all(n == 1 for n in Counter(m.tool_call_id for m in tool_msgs).values())
