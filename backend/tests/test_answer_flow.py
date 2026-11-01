"""chat() with the structured answer: stream order, answer check, retries, memory and the feedback endpoint."""

from dataclasses import replace

import pytest
from fakes import TranslatorLLM, hit, make_env, tool_msg
from langchain_core.messages import AIMessage
from pydantic import ValidationError

from core.agent.chat import chat
from core.agent.turn import UNSURE
from core.config import get_settings
from core.contracts.chat_events import ChatEventAdapter
from core.storage.feedback_store import FeedbackStore

SEARCH = tool_msg(("search_knowledge_base", {"query": "checkout"}))
GOOD = {"kind": "search", "headline": "Checkout uses one API.",
        "items": [{"label": "Pay for the cart", "api_key": "POST /v2/checkout", "detail": "creates the order"}]}
INVENTED = {"kind": "search", "headline": "Checkout uses two APIs.",
            "items": [{"label": "Pay for the cart", "api_key": "POST /v2/checkout"},
                      {"label": "Gift cards", "api_key": "POST /v2/gift-cards"}]}


def answer_msg(args: dict) -> AIMessage:
    return tool_msg(("AgentAnswer", args))


def run(env, message="Which APIs does checkout use?", session="s1", **kw):
    events = list(chat(session, message, None, **env, **kw))
    for i, e in enumerate(events):
        ChatEventAdapter.validate_python(e.model_dump(mode="json", exclude_none=True))
        assert e.seq == i
    assert events[-1].type == "done"
    return events


def types(events):
    return [e.type for e in events]


def settings(**kw):
    return replace(get_settings(), **kw)


def test_pass_on_first_try_stream_order(tmp_data_dir):
    env, *_ = make_env(tmp_data_dir, [SEARCH, answer_msg(GOOD)])
    ev = run(env)
    t = types(ev)
    assert t.count("answer") == 1 and t.count("token") == 1
    assert max(i for i, x in enumerate(t) if x == "result") < t.index("answer") < t.index("token") < t.index("done")
    assert ev[t.index("answer") - 1].type == "status" and ev[t.index("answer") - 1].data.stage == "writing"
    answer = ev[t.index("answer")].data
    assert answer.kind == "search" and answer.items[0].result_id and answer.items[0].status == "active"
    assert answer.sources == ["swagger_postman", "docs"] and answer.feedback is True
    token = ev[t.index("token")].data.text
    assert token.startswith("Checkout uses one API.\n- Pay for the cart: POST /v2/checkout - creates the order")
    assert ".json" not in token and ".md" not in token
    check = ev[-1].data.answer_check
    assert check.status == "pass" and check.attempts == 1 and check.reasons == [] and check.ms >= 0


def test_schema_tool_is_not_a_tool_call(tmp_data_dir, monkeypatch):
    monkeypatch.setenv("LOGS_DIR", str(tmp_data_dir / "logs"))
    from core.logs import reset_loggers

    reset_loggers()
    env, *_ = make_env(tmp_data_dir, [SEARCH, answer_msg(GOOD)])
    ev = run(env, session="s-tools")
    reset_loggers()
    assert [e.data.name for e in ev if e.type == "tool_call"] == ["search_knowledge_base"]
    assert [e.data.label for e in ev if e.type == "status" and e.data.stage == "calling_tool"] == ["Searching the knowledge base"]
    lines = (tmp_data_dir / "logs" / "agent.log").read_text().splitlines()
    turn = [ln for ln in lines if " turn " in ln][-1]
    assert "tools=search_knowledge_base " in turn and "AgentAnswer" not in turn
    check = [ln for ln in lines if " answer_check " in ln][-1]
    assert "status=pass" in check and "attempts=1" in check and "reasons=-" in check and "ms=" in check


def test_unknown_api_is_retried_and_passes(tmp_data_dir):
    llm = TranslatorLLM(answers=[GOOD])
    env, *_ = make_env(tmp_data_dir, [SEARCH, answer_msg(INVENTED)], llm=llm)
    ev = run(env)
    assert any(e.type == "status" and e.data.label == "Double-checking the answer" for e in ev)
    check = ev[-1].data.answer_check
    assert check.status == "retried" and check.attempts == 2 and check.reasons == ["unknown_api"]
    answer = next(e.data for e in ev if e.type == "answer")
    assert [i.api_key for i in answer.items] == ["POST /v2/checkout"]
    prompt = llm.retry_prompts[0][1].content
    assert "Your answer named `POST /v2/gift-cards`, which is not in the results; remove it or mark it missing." in prompt
    assert "POST /v2/checkout" in prompt and "acme-openapi.json" not in prompt
    schema = llm.retry_schemas[0]  # the retry may only name the found APIs
    with pytest.raises(ValidationError):
        schema.model_validate(INVENTED)


def test_still_failing_gives_a_partial_answer(tmp_data_dir):
    # the retry drops the invented API but writes a file name: still failing
    llm = TranslatorLLM(answers=[{**GOOD, "headline": "Checkout uses one API, see acme-openapi.json."}])
    env, *_ = make_env(tmp_data_dir, [SEARCH, answer_msg(INVENTED)], llm=llm)
    ev = run(env)
    check = ev[-1].data.answer_check
    assert check.status == "partial" and check.attempts == 2 and check.reasons == ["file_name"]
    answer = next(e.data for e in ev if e.type == "answer")
    assert [i.api_key for i in answer.items] == ["POST /v2/checkout"] and answer.confidence == "weak"
    assert "acme-openapi.json" not in answer.model_dump_json() and answer.headline.startswith("Checkout uses one API")


def test_partial_drops_unconfirmed_items(tmp_data_dir):
    llm = TranslatorLLM(answers=[RuntimeError("model down")])  # the retry itself fails: keep the first answer
    env, *_ = make_env(tmp_data_dir, [SEARCH, answer_msg(INVENTED)], llm=llm)
    ev = run(env)
    assert "error" not in types(ev)
    check = ev[-1].data.answer_check
    assert check.status == "partial" and check.attempts == 2 and check.reasons == ["unknown_api", "retry_failed"]
    answer = next(e.data for e in ev if e.type == "answer")
    assert [i.api_key for i in answer.items] == ["POST /v2/checkout"]
    assert "Not found in the results: POST /v2/gift-cards." in answer.not_covered


def test_unsure_on_fail_keeps_no_items(tmp_data_dir):
    llm = TranslatorLLM(answers=[INVENTED])
    env, *_ = make_env(tmp_data_dir, [SEARCH, answer_msg(INVENTED)], llm=llm)
    ev = run(env, settings=settings(answer_on_fail="unsure"))
    answer = next(e.data for e in ev if e.type == "answer")
    assert answer.headline == UNSURE and answer.items == [] and answer.confidence == "weak"
    assert ev[-1].data.answer_check.status == "partial"


def test_no_retry_when_attempts_or_time_are_used_up(tmp_data_dir):
    llm = TranslatorLLM(answers=[GOOD])
    env, *_ = make_env(tmp_data_dir, [SEARCH, answer_msg(INVENTED)], llm=llm)
    ev = run(env, settings=settings(answer_max_attempts=1))
    assert ev[-1].data.answer_check.status == "partial" and ev[-1].data.answer_check.attempts == 1
    (tmp_data_dir / "b").mkdir()
    env, *_ = make_env(tmp_data_dir / "b", [SEARCH, answer_msg(INVENTED)], llm=llm)
    ev = run(env, session="s-time", settings=settings(answer_time_budget_s=5))  # 5 s budget < one retry's 10 s
    assert ev[-1].data.answer_check.attempts == 1 and llm.retry_prompts == []


def test_check_disabled_is_skipped(tmp_data_dir):
    env, *_ = make_env(tmp_data_dir, [SEARCH, answer_msg(INVENTED)])
    ev = run(env, settings=settings(answer_check_enabled=False, feedback_enabled=False))
    check = ev[-1].data.answer_check
    assert check.status == "skipped" and check.attempts == 1 and check.reasons == []
    answer = next(e.data for e in ev if e.type == "answer")
    assert len(answer.items) == 2 and answer.feedback is False


def test_free_text_reply_is_wrapped_not_checked(tmp_data_dir):
    env, *_ = make_env(tmp_data_dir, [AIMessage(content="Hello! Ask me about backend APIs.")])
    ev = run(env, "hi")
    answer = next(e.data for e in ev if e.type == "answer")
    assert answer.kind == "question" and answer.headline == "Hello!" and answer.items == []
    assert "".join(e.data.text for e in ev if e.type == "token") == "Hello! Ask me about backend APIs."
    assert ev[-1].data.answer_check.status == "skipped" and ev[-1].data.answer_check.reasons == ["no_structured_answer"]


def fake_search(results):
    calls = []

    def search(query, mode=None, k=None, settings=None):
        calls.append((query, mode, k))
        return {"ok": True, "query": query, "mode": mode, "filters": {}, "no_good_match": not results, "results": results}

    search.calls = calls
    return search


def test_weak_results_search_again_then_answer(tmp_data_dir):
    llm = TranslatorLLM(answers=[GOOD], retry_queries=["pay for a cart"])
    weak = {"kind": "question", "headline": "Checkout pays for the cart."}
    env, *_ = make_env(tmp_data_dir, [answer_msg(weak)], llm=llm)  # answered without searching, no results
    search = fake_search([hit("api:0", 0.9)])
    ev = run(env, search=search)
    assert search.calls == [("pay for a cart", "hybrid", get_settings().retrieval_k * 2)]
    t = types(ev)
    assert "result" in t and t.index("result") < t.index("answer")
    check = ev[-1].data.answer_check
    assert check.status == "retried" and check.reasons == ["weak_results"] and check.attempts == 2
    assert next(e.data for e in ev if e.type == "answer").items[0].api_key == "POST /v2/checkout"


def test_research_uses_keyword_mode_for_an_exact_endpoint_and_stops_when_nothing_new(tmp_data_dir):
    llm = TranslatorLLM(answers=[GOOD])
    env, *_ = make_env(tmp_data_dir, [answer_msg({"kind": "question", "headline": "It refunds."})], llm=llm)
    search = fake_search([])
    ev = run(env, "What does POST /v2/refunds do?", search=search)
    assert search.calls[0][1] == "keyword"
    assert llm.retry_prompts == []  # nothing new found: no generation call
    check = ev[-1].data.answer_check
    assert check.status == "partial" and check.reasons == ["weak_results"]
    assert "The search found only weak matches for this question." in next(e.data for e in ev if e.type == "answer").not_covered


def test_research_strategy_searches_even_for_a_generation_failure(tmp_data_dir):
    llm = TranslatorLLM(answers=[GOOD])
    env, *_ = make_env(tmp_data_dir, [SEARCH, answer_msg(INVENTED)], llm=llm)
    search = fake_search([])
    ev = run(env, settings=settings(answer_retry_strategy="research"), search=search)
    assert search.calls and llm.retry_prompts == [] and ev[-1].data.answer_check.status == "partial"


def test_two_turn_memory_keeps_the_answer_text(tmp_data_dir):
    llm = TranslatorLLM()
    env, _model, agent = make_env(tmp_data_dir, [SEARCH, answer_msg(GOOD), answer_msg(GOOD)], llm=llm)
    run(env, session="s-mem")
    config = {"configurable": {"thread_id": "s-mem"}}
    last = agent.get_state(config).values["messages"][-1]
    assert isinstance(last, AIMessage) and last.content.startswith("Checkout uses one API.") and not last.tool_calls
    assert agent.get_state(config).next == ()
    ev = run(env, "and who owns it?", session="s-mem")
    assert "error" not in types(ev)
    assert llm.rewrite_inputs and "Checkout uses one API." in llm.rewrite_inputs[0]
    assert "POST /v2/checkout - creates the order" in llm.rewrite_inputs[0]
    # the follow-up answered from the first turn's results without a new search: still grounded
    assert ev[-1].data.answer_check.status == "pass"


def test_turn_answer_is_stored_for_feedback(tmp_data_dir):
    env, *_ = make_env(tmp_data_dir, [SEARCH, answer_msg(GOOD)])
    ev = run(env, session="s-fb")
    row = FeedbackStore().answer(ev[-1].data.message_id)
    assert row["session_id"] == "s-fb" and row["question"] == "Which APIs does checkout use?"
    assert row["check_status"] == "pass" and row["attempts"] == 1 and row["answer_text"].startswith("Checkout uses one API.")
    assert "POST /v2/checkout" in row["answer_json"] and len(__import__("json").loads(row["result_ids_json"])) == 3


@pytest.fixture
def client(tmp_data_dir, monkeypatch):
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    from fastapi.testclient import TestClient

    from api.app import create_app

    with TestClient(create_app(), raise_server_exceptions=False) as c:
        yield c


def test_feedback_endpoint_stores_and_validates(client):
    r = client.post("/feedback", json={"session_id": "s", "message_id": "m-unknown", "rating": "down", "comment": " wrong API "})
    assert r.status_code == 200 and r.json() == {"ok": True}
    rows = FeedbackStore().feedback("m-unknown")
    assert len(rows) == 1 and rows[0]["rating"] == "down" and rows[0]["comment"] == "wrong API" and rows[0]["session_id"] == "s"
    assert client.post("/feedback", json={"session_id": "s", "message_id": "m", "rating": "meh"}).status_code == 422
    assert client.post("/feedback", json={"session_id": "s", "rating": "up"}).status_code == 422
    assert len(FeedbackStore().feedback()) == 1



def test_check_disabled_still_removes_file_names(tmp_data_dir):
    named = {**GOOD, "items": [{"label": "Pay", "api_key": "POST /v2/checkout", "detail": "see acme-openapi.json"}]}
    env, _model, agent = make_env(tmp_data_dir, [SEARCH, answer_msg(named)])
    ev = run(env, session="s-off", settings=settings(answer_check_enabled=False))
    answer = next(e.data for e in ev if e.type == "answer")
    token = "".join(e.data.text for e in ev if e.type == "token")
    assert "acme-openapi.json" not in answer.model_dump_json() and "acme-openapi.json" not in token
    memory = agent.get_state({"configurable": {"thread_id": "s-off"}}).values["messages"][-1].content
    assert "acme-openapi.json" not in memory
    assert "acme-openapi.json" not in FeedbackStore().answer(ev[-1].data.message_id)["answer_text"]


def test_free_text_reply_file_names_are_removed(tmp_data_dir):
    env, *_ = make_env(tmp_data_dir, [SEARCH, AIMessage(content="Checkout uses POST /v2/checkout.\nSource: checkout-flow.md")])
    ev = run(env)
    token = "".join(e.data.text for e in ev if e.type == "token")
    assert token == "Checkout uses POST /v2/checkout.\nSource:"


def _result(key, score, rid, status="active"):
    from core.contracts.chat_events import ResultData

    m, _, p = key.partition(" ")
    return ResultData(id=rid, api_key=key, group="docs", method=m, path=p, title=key, score=score, match_reason="m",
                      status=status, platforms=[], evidence=[])


def drain(gen):
    """(events, return value) of a generator such as check_and_retry."""
    events = []
    while True:
        try:
            events.append(next(gen))
        except StopIteration as stop:
            return events, stop.value


def test_generation_retry_works_from_trimmed_results():
    from core.agent.answer import AgentAnswer
    from core.agent.runtime import AgentRuntime
    from core.agent.turn import Draft, Emitter, Found, Turn, check_and_retry

    found = Found(results=[_result("POST /v2/checkout", 0.9, "a"), _result("GET /v2/faq", 0.1, "b")],
                  earlier=[_result("GET /v2/old", 0.8, "c"), _result("GET /v2/used", 0.8, "d")])
    ans = AgentAnswer(kind="search", headline="h", items=[{"label": "Used", "api_key": "GET /v2/used"}])
    assert {x.id for x in found.retry_results(ans, settings())} == {"a", "d"}  # weak this-turn and unrelated earlier dropped
    llm = TranslatorLLM(answers=[GOOD])
    invented = AgentAnswer(kind="search", headline="h", items=[{"label": "Used", "api_key": "GET /v2/used"},
                                                               {"label": "Gift", "api_key": "POST /v2/gift-cards"}])
    turn = Turn(Emitter("s-trim"), found=found)
    events, out = drain(check_and_retry(turn, Draft(invented), "q", AgentRuntime(agent=None, llm=llm), settings()))
    assert [e.data.step for e in events] == ["recheck"] and out.check.status == "retried"
    schema = llm.retry_schemas[0]
    enum = schema.model_json_schema()["$defs"]["AgentItem"]["properties"]["api_key"]["anyOf"][0]["enum"]
    assert sorted(enum) == ["GET /v2/used", "POST /v2/checkout"]
    assert "GET /v2/faq" not in llm.retry_prompts[0][1].content
    only_weak = Found(results=[_result("GET /v2/faq", 0.1, "b")])
    assert [x.id for x in only_weak.retry_results(AgentAnswer(kind="search", headline="h"), settings())] == ["b"]


def test_check_and_retry_runs_on_the_given_runtime_without_a_stream():
    """The retry model comes from the runtime (crag, else llm); its tokens count as CRAG tokens of the turn."""
    from fakes import counted_llm

    from core.agent.answer import AgentAnswer
    from core.agent.runtime import AgentRuntime
    from core.agent.turn import Draft, Emitter, Found, Turn, check_and_retry
    from core.llm.policy import tokens_of, use_recorder

    chat_llm = TranslatorLLM(answers=[GOOD])
    crag = counted_llm(tool_msg(("AgentAnswer", GOOD), usage={"input_tokens": 7, "output_tokens": 3}), model_id="m-crag")
    turn = Turn(Emitter("s-rt", seq=5), found=Found(results=[_result("POST /v2/checkout", 0.9, "a")]))
    with use_recorder() as rec:
        events, out = drain(check_and_retry(turn, Draft(AgentAnswer.model_validate(INVENTED)), "q",
                                            AgentRuntime(agent=None, llm=chat_llm, crag=crag), settings()))
    assert [(e.seq, e.data.step) for e in events] == [(5, "recheck")] and turn.events.steps == ["recheck"]
    assert out.check.status == "retried" and out.check.reasons == ["unknown_api"]
    assert [i.api_key for i in out.final.items] == ["POST /v2/checkout"] and out.text.startswith("Checkout uses one API.")
    assert crag.main.calls == 1 and chat_llm.retry_prompts == []
    assert tokens_of(rec) == [("crag", "m-crag", 7, 3)]


def test_retry_turn_event_order(tmp_data_dir):
    llm = TranslatorLLM(answers=[GOOD])
    env, *_ = make_env(tmp_data_dir, [SEARCH, answer_msg(INVENTED)], llm=llm)
    ev = run(env)
    steps = [e.type + (":" + e.data.step if e.type == "status" else "") for e in ev]
    assert steps == ["status:understand", "status:search", "status:search", "tool_call", "tool_result", "source", "source",
                     "source", "result", "result", "result", "status:compare", "status:check", "status:recheck",
                     "status:write", "answer", "token", "done"]


def test_a_failing_build_still_answers(tmp_data_dir, monkeypatch):
    import core.agent.turn as turn_mod

    def boom(*a, **k):
        raise RuntimeError("bug")

    monkeypatch.setattr(turn_mod, "build_answer", boom)
    env, *_ = make_env(tmp_data_dir, [SEARCH, answer_msg(GOOD)])
    ev = run(env)
    assert "error" not in types(ev)
    answer = next(e.data for e in ev if e.type == "answer")
    assert answer.headline == "Checkout uses one API." and answer.items == []
    check = ev[-1].data.answer_check
    assert check.status == "skipped" and check.reasons == ["build_failed"]


def test_follow_up_without_a_search_sends_the_earlier_results_it_points_to(tmp_data_dir):
    import json

    env, *_ = make_env(tmp_data_dir, [SEARCH, answer_msg(GOOD), answer_msg(GOOD)])
    first = run(env, session="s-carry")
    first_ids = [e.data.id for e in first if e.type == "result"]
    ev = run(env, "what does it return?", session="s-carry")
    t = types(ev)
    assert "tool_call" not in t
    answer = ev[t.index("answer")].data
    rid = answer.items[0].result_id
    assert rid and rid in first_ids
    carried = [i for i, e in enumerate(ev) if e.type == "result"]
    assert [ev[i].data.id for i in carried] == [rid]  # only the result the item points to, once
    assert carried[0] < t.index("answer")
    row = FeedbackStore().answer(ev[-1].data.message_id)
    assert json.loads(row["result_ids_json"]) == [rid]
    # a turn that found the result itself does not send it twice
    assert sum(1 for e in first if e.type == "result" and e.data.id == rid) == 1


def test_replacement_from_a_deprecation_note_is_not_retried_or_missing(tmp_data_dir):
    # GET /v2/payments/cards is deprecated in the docs result; the model also lists its replacement as an item
    dep = {"kind": "question", "headline": "The cards endpoint is deprecated.",
           "items": [{"label": "Saved cards", "api_key": "GET /v2/payments/cards", "replaced_by": "GET /v2/payment-methods"},
                     {"label": "Payment methods", "api_key": "GET /v2/payment-methods", "detail": "its replacement"}]}
    llm = TranslatorLLM(answers=[GOOD])
    env, *_ = make_env(tmp_data_dir, [SEARCH, answer_msg(dep)], llm=llm)
    ev = run(env, "How do I list saved cards?")
    assert llm.retry_prompts == []
    assert ev[-1].data.answer_check.status == "pass"
    answer = next(e.data for e in ev if e.type == "answer")
    assert [(i.api_key, i.missing, i.replaced_by) for i in answer.items] == [
        ("GET /v2/payments/cards", False, "GET /v2/payment-methods")]


def test_a_slow_retry_stops_at_the_time_budget(tmp_data_dir, monkeypatch):
    import threading
    import time

    import core.agent.turn as turn_mod

    release = threading.Event()

    def slow():
        release.wait(5)
        return GOOD

    monkeypatch.setattr(turn_mod, "RETRY_SECONDS", 0)
    monkeypatch.setattr(turn_mod, "MIN_RETRY_TIMEOUT_S", 0.3)
    llm = TranslatorLLM(answers=[slow])
    env, *_ = make_env(tmp_data_dir, [SEARCH, answer_msg(INVENTED)], llm=llm)
    t0 = time.perf_counter()
    try:
        ev = run(env, settings=settings(answer_time_budget_s=1))  # the retry gets the rest of the 1 s budget
    finally:
        release.set()
    assert time.perf_counter() - t0 < 3
    assert len(llm.retry_prompts) == 1  # the retry did start
    check = ev[-1].data.answer_check
    assert check.status == "partial" and check.attempts == 2 and check.reasons == ["unknown_api", "retry_timeout"]
    answer = next(e.data for e in ev if e.type == "answer")
    assert [i.api_key for i in answer.items] == ["POST /v2/checkout"] and answer.confidence == "weak"
    assert "error" not in types(ev)


def test_retry_model_uses_the_crag_reasoning_effort_and_the_timeout():
    from langchain_openai import ChatOpenAI

    from core.agent.turn import retry_model

    llm = ChatOpenAI(model="m", api_key="YOUR_API_KEY", base_url="http://localhost:1", reasoning_effort="low")
    out = retry_model(llm, settings(llm_crag_effort="minimal"), 7.5)
    assert out.reasoning_effort == "minimal" and out.model_kwargs["timeout"] == 7.5
    assert out._get_request_payload([])["timeout"] == 7.5  # sent with the request
    assert retry_model(TranslatorLLM(), settings(), 3) is not None


def test_partial_answer_does_not_call_a_replacement_unconfirmed():
    from core.agent.answer import AgentAnswer
    from core.agent.runtime import AgentRuntime
    from core.agent.turn import Draft, Emitter, Found, Turn, check_and_retry

    cards = _result("GET /v2/payments/cards", 0.9, "c", status="deprecated")
    ans = AgentAnswer(kind="question", headline="h", items=[
        {"label": "Cards", "api_key": "GET /v2/payments/cards", "replaced_by": "GET /v2/payment-methods"},
        {"label": "New", "api_key": "GET /v2/payment-methods"}, {"label": "Gift", "api_key": "POST /v2/gift-cards"}])
    turn = Turn(Emitter("s-rep"), found=Found(results=[cards]))
    events, out = drain(check_and_retry(turn, Draft(ans), "q", AgentRuntime(agent=None), settings(answer_max_attempts=1)))
    assert events == [] and out.check.status == "partial" and out.check.reasons == ["unknown_api"]
    assert [i.api_key for i in out.final.items] == ["GET /v2/payments/cards"]
    assert out.final.not_covered == ["Not found in the results: POST /v2/gift-cards."]


def test_partial_keeps_items_that_name_no_api_when_retrieval_was_strong():
    from core.agent.answer import AgentAnswer
    from core.agent.runtime import AgentRuntime
    from core.agent.turn import Draft, Emitter, Found, Turn, check_and_retry

    ans = AgentAnswer(kind="search", headline="The knowledge base lists 2 teams.", items=[
        {"label": "Storefront team", "api_key": None}, {"label": "Payments team", "api_key": None},
        {"label": "Gift", "api_key": "POST /v2/gift-cards"}])
    for strong, expected in ((True, ["Storefront team", "Payments team"]), (False, [])):
        hits = [{"id": "a:0", "weak": not strong}]
        turn = Turn(Emitter("s-teams"), found=Found(results=[], tool_results=[("search_knowledge_base", {"results": hits})]))
        _events, out = drain(check_and_retry(turn, Draft(ans), "q", AgentRuntime(agent=None), settings(answer_max_attempts=1)))
        assert [i.label for i in out.final.items] == expected
        assert ("Not found in the results: POST /v2/gift-cards." in out.final.not_covered) == strong


def test_partial_headline_does_not_name_an_endpoint_the_list_says_was_not_found():
    from core.agent.answer import AgentAnswer
    from core.agent.runtime import AgentRuntime
    from core.agent.turn import PARTIAL, Draft, Emitter, Found, Turn, check_and_retry

    cards = _result("GET /v2/payments/cards", 0.9, "c")
    ans = AgentAnswer(kind="question", headline="Use POST /v2/gift-cards to sell a card.", items=[
        {"label": "Cards", "api_key": "GET /v2/payments/cards"}, {"label": "Gift", "api_key": "POST /v2/gift-cards"}])
    turn = Turn(Emitter("s-head"), found=Found(results=[cards]))
    _events, out = drain(check_and_retry(turn, Draft(ans), "q", AgentRuntime(agent=None), settings(answer_max_attempts=1)))
    assert out.final.headline == PARTIAL
    assert "Not found in the results: POST /v2/gift-cards." in out.final.not_covered
