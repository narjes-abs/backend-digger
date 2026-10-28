"""Corrective RAG: weak hits kept out of the model's text (events keep them), the retry search settings, and the
answer check's retry tokens in the turn's usage."""

import json
from dataclasses import replace

from fakes import TranslatorLLM, counted_llm, hit, make_env, tool_msg
from langchain_core.messages import ToolMessage

from core.agent.chat import chat
from core.config import get_settings
from core.tools._common import for_model

SEARCH = tool_msg(("search_knowledge_base", {"query": "checkout"}))
GOOD = {"kind": "search", "headline": "Checkout uses one API.",
        "items": [{"label": "Pay for the cart", "api_key": "POST /v2/checkout", "detail": "creates the order"}]}
INVENTED = {"kind": "search", "headline": "Checkout uses two APIs.",
            "items": [{"label": "Pay for the cart", "api_key": "POST /v2/checkout"},
                      {"label": "Gift cards", "api_key": "POST /v2/gift-cards"}]}
U73 = {"input_tokens": 7, "output_tokens": 3}
HAIKU, MINI = "anthropic/claude-haiku-5.5", "openai/gpt-4.1-mini"


def settings(**kw):
    return replace(get_settings(), **kw)


def run(env, message="Which APIs does checkout use?", session="s1", **kw):
    events = list(chat(session, message, None, **env, **kw))
    assert events[-1].type == "done"
    return events


def answer_msg(args):
    return tool_msg(("AgentAnswer", args))


def fake_search(results):
    calls = []

    def search(query, mode=None, k=None, settings=None):
        calls.append((query, mode, k))
        return {"ok": True, "query": query, "mode": mode, "filters": {}, "no_good_match": not results, "results": results}

    search.calls = calls
    return search


# ---- A: grading (pure) ---------------------------------------------------------------------------------------------

def test_for_model_drops_weak_search_hits_and_keeps_the_input():
    full = {"ok": True, "query": "q", "results": [hit("api:0", 0.9), hit("faq:0", 0.1, weak=True)], "no_good_match": False}
    graded = for_model("search_knowledge_base", full)
    assert [h["id"] for h in graded["results"]] == ["api:0"] and graded["no_good_match"] is False
    assert graded["weak_dropped"] == 1 and len(full["results"]) == 2  # the full result is not changed


def test_for_model_all_weak_gives_the_no_good_match_shape():
    full = {"ok": True, "query": "q", "results": [hit("faq:0", 0.1, weak=True)], "no_good_match": False}
    graded = for_model("search_knowledge_base", full)
    assert graded["results"] == [] and graded["no_good_match"] is True


def test_for_model_other_tools():
    strong = {"id": "a", "weak": False}
    weak = {"id": "b", "weak": True}
    owners = {"ok": True, "query": "x", "teams": [{"team": "T1", "mentions": 1, "strong": 1, "evidence": [strong, weak]},
                                                  {"team": "T2", "mentions": 1, "strong": 0, "evidence": [weak]}]}
    g = for_model("who_owns", owners)
    assert [t["team"] for t in g["teams"]] == ["T1"] and g["teams"][0]["evidence"] == [strong]
    none = for_model("who_owns", {"ok": True, "query": "x", "teams": [{"team": "T2", "evidence": [weak]}]})
    assert none["teams"] == [] and none["message"].startswith("No team is recorded")
    # evidence is capped, so a team can have strong passages that are not listed: it stays, counts match the model's view
    capped = for_model("who_owns", {"ok": True, "query": "x",
                                    "teams": [{"team": "T3", "mentions": 5, "strong": 2, "evidence": [weak, weak, weak]}]})
    assert capped["teams"] == [{"team": "T3", "mentions": 2, "strong": 2, "evidence": []}] and capped["weak_dropped"] == 3
    mixed = for_model("who_owns", {"ok": True, "query": "x",
                                   "teams": [{"team": "T4", "mentions": 3, "strong": 3, "evidence": [strong]}]})
    assert mixed["teams"][0]["mentions"] == 3
    near = for_model("suggest_missing_api", {"ok": True, "near_apis": [strong, weak], "enough_info": False})
    assert near["near_apis"] == [strong]
    gone = for_model("suggest_missing_api", {"ok": True, "near_apis": [weak], "covered_terms": ["refund"],
                                             "missing_terms": ["gift"], "enough_info": False})
    assert gone["near_apis"] == [] and gone["covered_terms"] == [] and gone["missing_terms"] == ["refund", "gift"]
    found = {"ok": True, "found": True, "results": [{"id": "x"}]}
    assert for_model("find_api", found) is found
    clean = {"ok": True, "results": [strong], "no_good_match": False}
    assert for_model("search_knowledge_base", clean) is clean
    failed = {"ok": False, "error": "boom"}
    assert for_model("search_knowledge_base", failed) is failed


# ---- A: grading in the chat stream -----------------------------------------------------------------------------------

def _model_tool_text(model) -> str:
    """The search tool result as the model read it on its second call."""
    msgs = [m for m in model.seen[1] if isinstance(m, ToolMessage)]
    return msgs[-1].content


def test_drop_weak_on_hides_weak_hits_from_the_model_but_not_from_events(tmp_data_dir):
    env, model, _ = make_env(tmp_data_dir, [SEARCH, answer_msg(GOOD)])
    ev = run(env, settings=settings(crag_drop_weak=True))
    seen = json.loads(_model_tool_text(model))
    assert [h["id"] for h in seen["results"]] == ["api:0", "doc:0"] and seen["weak_dropped"] == 1
    assert {e.data.id for e in ev if e.type == "source"} == {"api:0", "doc:0", "faq:0"}
    result = next(e.data.result for e in ev if e.type == "tool_result")
    assert [h["id"] for h in result["results"]] == ["api:0", "doc:0", "faq:0"]
    assert ev[-1].data.answer_check.status == "pass"


def test_drop_weak_off_shows_every_hit_to_the_model(tmp_data_dir):
    env, model, _ = make_env(tmp_data_dir, [SEARCH, answer_msg(GOOD)])
    ev = run(env, settings=settings(crag_drop_weak=False))
    seen = json.loads(_model_tool_text(model))
    assert [h["id"] for h in seen["results"]] == ["api:0", "doc:0", "faq:0"] and "weak_dropped" not in seen
    assert {e.data.id for e in ev if e.type == "source"} == {"api:0", "doc:0", "faq:0"}


# ---- B: retry search -------------------------------------------------------------------------------------------------

def test_retry_search_uses_the_k_multiplier(tmp_data_dir):
    llm = TranslatorLLM(answers=[GOOD], retry_queries=["pay for a cart"])
    env, *_ = make_env(tmp_data_dir, [answer_msg({"kind": "question", "headline": "Checkout pays for the cart."})], llm=llm)
    search = fake_search([hit("api:0", 0.9)])
    run(env, search=search, settings=settings(crag_retry_k_multiplier=3))
    assert search.calls == [("pay for a cart", "hybrid", get_settings().retrieval_k * 3)]


def test_retry_search_skips_keyword_mode_when_exact_path_keyword_is_off(tmp_data_dir):
    llm = TranslatorLLM(answers=[GOOD])
    env, *_ = make_env(tmp_data_dir, [answer_msg({"kind": "question", "headline": "It refunds."})], llm=llm)
    search = fake_search([])
    run(env, "What does POST /v2/refunds do?", search=search, settings=settings(crag_exact_path_keyword=False))
    assert search.calls and all(mode == "hybrid" for _q, mode, _k in search.calls)


# ---- D: usage ----------------------------------------------------------------------------------------------------

def test_retry_and_rewrite_tokens_count_in_the_turn_usage(tmp_data_dir, monkeypatch):
    monkeypatch.setenv("LOGS_DIR", str(tmp_data_dir / "logs"))
    from core.logs import reset_loggers

    reset_loggers()
    # the agent's two model calls give 10 + 10 input / 5 + 5 output tokens (ScriptedChatModel)
    plain = make_env(tmp_data_dir, [SEARCH, answer_msg(GOOD)])[0]
    base = run(plain, session="s-base")[-1].data.usage
    assert (base.input_tokens, base.output_tokens) == (20, 10)
    chat_model = get_settings().chat_model  # the scripted agent answers as the use's model
    # a generation retry: one more call by the CRAG model (7 in / 3 out), kept apart under that model
    (tmp_data_dir / "b").mkdir()
    env, *_ = make_env(tmp_data_dir / "b", [SEARCH, answer_msg(INVENTED)])
    env = {"runtime": replace(env["runtime"], crag=counted_llm(tool_msg(("AgentAnswer", GOOD), usage=U73), model_id=HAIKU))}
    ev = run(env, session="s-retry")
    assert ev[-1].data.answer_check.status == "retried"
    usage = ev[-1].data.usage
    assert (usage.input_tokens, usage.output_tokens) == (27, 13)
    assert [(p.use, p.model, p.input_tokens, p.output_tokens) for p in usage.by_model] == \
        [("chat", chat_model, 20, 10), ("crag", HAIKU, 7, 3)]
    # a retrieval retry: the query rewrite and the regeneration both count
    (tmp_data_dir / "c").mkdir()
    env, *_ = make_env(tmp_data_dir / "c", [answer_msg({"kind": "question", "headline": "Checkout pays."})])
    crag = counted_llm(tool_msg(("RetryQueries", {"queries": ["pay for a cart"]}), usage=U73),
                       tool_msg(("AgentAnswer", GOOD), usage=U73), model_id=HAIKU)
    ev = run({"runtime": replace(env["runtime"], crag=crag)}, session="s-research", search=fake_search([hit("api:0", 0.9)]))
    assert ev[-1].data.answer_check.status == "retried"
    assert (ev[-1].data.usage.input_tokens, ev[-1].data.usage.output_tokens) == (10 + 14, 5 + 6)
    reset_loggers()
    turn = [ln for ln in (tmp_data_dir / "logs" / "agent.log").read_text().splitlines() if " turn " in ln][-1]
    assert "input_tokens=24 " in turn and "output_tokens=11 " in turn
    assert f"by_model=chat|{chat_model}|10|5,crag|{HAIKU}|14|6" in turn
    assert f"crag_model={HAIKU} crag_input_tokens=14 crag_output_tokens=6" in turn


def test_translation_and_follow_ups_count_once_in_the_turn_usage(tmp_data_dir):
    """Query translation and follow-ups are paid calls of the turn: they are in `done.usage` under the model that
    answered, and a usage handler attached to the model (evaluation's translator meter) does not count them again."""
    from langchain_core.callbacks import UsageMetadataCallbackHandler

    handler = UsageMetadataCallbackHandler()
    llm = counted_llm(tool_msg(("SubQueries", {"queries": ["checkout apis", "checkout owner"]}), usage=U73),
                      tool_msg(("FollowUps", {"questions": ["Who owns POST /v2/checkout?"]}), usage={"input_tokens": 4, "output_tokens": 2}),
                      use="chat", model_id=MINI).model_copy(update={"callbacks": [handler]})
    env, *_ = make_env(tmp_data_dir, [SEARCH, answer_msg(GOOD)], llm=llm)
    ev = run(env, message="Which APIs does the checkout flow use and who owns them?")
    parts = {(p.use, p.model): (p.input_tokens, p.output_tokens) for p in ev[-1].data.usage.by_model}
    assert parts[("chat", MINI)] == (7 + 4, 3 + 2)
    assert ev[-1].data.follow_ups[0] == "Who owns POST /v2/checkout?"
    assert handler.usage_metadata == {}


# ---- the model reads whole chunks, not 200-character snippets ------------------------------------------------------

def _hit(id_: str, weak: bool = False) -> dict:
    return {"id": id_, "source": "s", "location": "l", "api_key": None, "team": None, "score": 0.9, "weak": weak,
            "snippet": "Team one."}


class _Chunks:
    def __init__(self, texts):
        self.texts = texts
        self.keyword = self  # `keyword_store(stores)` reads `stores.keyword`

    def get_many(self, ids):
        return {i: (self.texts[i], {}) for i in ids if i in self.texts}


def test_with_full_text_gives_the_strongest_hits_their_whole_chunk():
    from core.tools._common import FULL_TEXT_CHARS, FULL_TEXT_HITS, with_full_text

    long = "Team one. " + "x " * 300 + "LAST TEAM"  # the last item sits far past the 200-character snippet
    texts = {f"d:{i}": long for i in range(FULL_TEXT_HITS + 1)} | {"w:0": "weak text"}
    hits = [_hit(f"d:{i}") for i in range(FULL_TEXT_HITS + 1)] + [_hit("w:0", weak=True)]
    full = {"ok": True, "query": "q", "results": hits, "no_good_match": False}
    out = with_full_text("search_knowledge_base", full, _Chunks(texts))
    got = out["results"]
    assert all("LAST TEAM" in h["snippet"] for h in got[:FULL_TEXT_HITS])  # the strongest hits are whole
    assert got[FULL_TEXT_HITS]["snippet"] == "Team one." and got[-1]["snippet"] == hits[-1]["snippet"]  # the rest and weak keep theirs
    assert all(len(h["snippet"]) <= FULL_TEXT_CHARS for h in got) and full["results"] == hits  # input unchanged


def test_with_full_text_who_owns_evidence_and_unknown_ids():
    from core.tools._common import with_full_text

    owners = {"ok": True, "query": "x", "teams": [{"team": "T", "evidence": [{"id": "a", "weak": False, "snippet": "s"},
                                                                         {"id": "gone", "weak": False, "snippet": "t"}]}]}
    out = with_full_text("who_owns", owners, _Chunks({"a": "whole   text"}))
    assert [e["snippet"] for e in out["teams"][0]["evidence"]] == ["whole text", "t"]
    assert with_full_text("find_api", owners, _Chunks({})) is owners
    assert with_full_text("who_owns", owners, _Chunks({})) is owners  # nothing known: unchanged


def test_middleware_widens_the_model_view_but_keeps_the_artifact(monkeypatch):
    import json

    from langchain_core.messages import ToolMessage

    from core.agent import agent as A

    full = {"ok": True, "query": "q", "results": [_hit("d:0")], "no_good_match": False}
    monkeypatch.setattr(A, "with_full_text", lambda name, res: {**res, "results": [{**res["results"][0], "snippet": "WHOLE"}]})
    req = type("R", (), {"tool_call": {"name": "search_knowledge_base"}})()
    out = A.DropWeakResults().wrap_tool_call(req, lambda r: ToolMessage(content=json.dumps(full), tool_call_id="1"))
    assert json.loads(out.content)["results"][0]["snippet"] == "WHOLE" and out.artifact == full
