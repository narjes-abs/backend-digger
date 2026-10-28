"""Structured answer (build_answer, answer_to_text) and the answer check (check_answer): pure functions."""

from types import SimpleNamespace

from core.agent.answer import (
    AgentAnswer,
    AgentItem,
    answer_to_text,
    build_answer,
    first_sentence,
    wrap_text,
)
from core.agent.check import RetrievalSignals, check_answer, signals_from_tools
from core.contracts.chat_events import Evidence, ResultData


def res(api_key: str, group: str = "swagger_postman", status: str = "active", rid: str | None = None) -> ResultData:
    method, _, path = api_key.partition(" ")
    return ResultData(id=rid or f"r_{group}_{api_key}", api_key=api_key, group=group, method=method, path=path,
                      title=api_key, score=0.9, match_reason="m", status=status, platforms=[],
                      evidence=[Evidence(kind="spec", source="acme-openapi.json", location="paths", snippet="text")])


def item(label: str, api_key: str | None, **kw) -> AgentItem:
    return AgentItem(label=label, api_key=api_key, **kw)


STRONG = RetrievalSignals(strong_hits=3, searched=True)


# ---- build_answer --------------------------------------------------------------------------------------------------

def test_items_match_results_case_and_whitespace_insensitive_and_by_path():
    results = [res("POST /v2/checkout"), res("POST /v2/checkout", group="docs"), res("GET /v2/orders/{id}", group="docs")]
    ans = AgentAnswer(kind="search", headline="Two APIs.", items=[
        item("Pay", "post   /V2/checkout"), item("Order", "/v2/orders/{id}"), item("Gift cards", "POST /v2/gift-cards", missing=True)])
    data = build_answer(ans, results)
    pay, order, gift = data.items
    assert pay.result_id == results[0].id and pay.status == "active"
    assert order.result_id == results[2].id  # matched on the path alone
    assert gift.result_id is None and gift.missing and gift.status is None
    assert data.sources == ["swagger_postman", "docs"] and data.confidence == "strong" and not data.numbered


def test_cap_keeps_deprecated_items_and_counts_the_rest():
    results = [res(f"GET /a{i}") for i in range(7)] + [res("GET /old", status="deprecated", group="docs")]
    items = [item(f"A{i}", f"GET /a{i}") for i in range(6)] + [item("Old", "GET /old")]
    data = build_answer(AgentAnswer(kind="how_to", headline="Steps.", items=items), results)
    assert len(data.items) == 5 and data.more_count == 2 and data.numbered
    assert data.items[-1].api_key == "GET /old" and data.items[-1].status == "deprecated"
    assert [i.api_key for i in data.items[:4]] == ["GET /a0", "GET /a1", "GET /a2", "GET /a3"]
    assert "docs" in data.sources  # sources follow the kept items only
    assert any("GET /old is deprecated" in w for w in data.warnings)


def test_deprecated_warning_added_once_with_replacement():
    results = [res("GET /v2/payments/cards", status="deprecated")]
    data = build_answer(AgentAnswer(kind="question", headline="Use payment methods.", items=[
        item("Cards", "GET /v2/payments/cards", replaced_by="GET /v2/payment-methods")]), results)
    assert data.warnings == ["GET /v2/payments/cards is deprecated; use GET /v2/payment-methods instead."]
    already = build_answer(AgentAnswer(kind="question", headline="h", warnings=["GET /v2/payments/cards is deprecated."],
                                       items=[item("Cards", "GET /v2/payments/cards")]), results)
    assert already.warnings == ["GET /v2/payments/cards is deprecated."]


def test_unrelated_and_clarify_carry_no_items_and_no_sources():
    results = [res("POST /v2/checkout")]
    un = build_answer(AgentAnswer(kind="unrelated", headline="I can only help with your backend APIs.",
                                  items=[item("x", "POST /v2/checkout")]), results)
    assert un.items == [] and un.sources == []
    cl = build_answer(AgentAnswer(kind="clarify", headline="Which one?", choices=["web checkout", "mobile checkout"]), results)
    assert cl.choices == ["web checkout", "mobile checkout"] and cl.sources == []


def test_no_items_uses_groups_of_strong_results_and_feedback_follows_settings():
    results = [res("POST /v2/checkout", group="docs"), res("POST /x", group="suggested")]
    data = build_answer(AgentAnswer(kind="question", headline="It pays."), results, SimpleNamespace(feedback_enabled=False))
    assert data.sources == ["docs"] and data.feedback is False  # a proposal is not a source


def test_weak_confidence_when_nothing_matches():
    assert build_answer(AgentAnswer(kind="search", headline="h"), [], retrieval_weak=True).confidence == "weak"
    assert build_answer(AgentAnswer(kind="search", headline="h", items=[item("x", "GET /nope")]),
                        [res("GET /a")]).confidence == "weak"


def test_no_file_names_in_the_built_answer():
    data = build_answer(AgentAnswer(kind="search", headline="Checkout.", items=[item("Pay", "POST /v2/checkout")]),
                        [res("POST /v2/checkout")])
    assert "acme-openapi.json" not in data.model_dump_json() and "acme-openapi.json" not in answer_to_text(data)


# ---- answer_to_text ------------------------------------------------------------------------------------------------

def test_answer_to_text_lines():
    results = [res("POST /v2/checkout"), res("GET /old", status="deprecated", group="docs")]
    data = build_answer(AgentAnswer(kind="how_to", headline="Two steps.", items=[
        item("Pay", "POST /v2/checkout", detail="creates the order"), item("Old cards", "GET /old"),
        item("Gift", "POST /gift", missing=True)], not_covered=["refunds"]), results)
    text = answer_to_text(data)
    assert text.splitlines() == [
        "Two steps.",
        "1. Pay: POST /v2/checkout - creates the order",
        "2. Old cards: GET /old (deprecated)",
        "3. Gift: POST /gift (not an existing API)",
        "Warning: GET /old is deprecated.",
        "Not covered: refunds",
        "Found in: Swagger / Postman, Docs",
    ]
    plain = answer_to_text(build_answer(AgentAnswer(kind="search", headline="One.", items=[item("Pay", "POST /v2/checkout")]),
                                        [res("POST /v2/checkout", group="service_catalog"), res("POST /v2/checkout", group="my_wiki")]))
    assert "- Pay: POST /v2/checkout" in plain and plain.endswith("Found in: Service catalogue, My wiki")


def test_wrap_text_and_first_sentence():
    assert first_sentence("Checkout uses POST /v2/checkout. It is owned by Storefront.") == "Checkout uses POST /v2/checkout."
    data = wrap_text("Hello! Ask me about APIs.", [])
    assert data.kind == "question" and data.headline == "Hello!" and data.items == [] and data.sources == []


# ---- check_answer --------------------------------------------------------------------------------------------------

def test_check_passes_grounded_answer():
    results = [res("POST /v2/checkout")]
    out = check_answer(AgentAnswer(kind="search", headline="Checkout.", items=[item("Pay", "POST /v2/checkout")]), results, STRONG)
    assert out.ok and out.phase is None and out.reasons == []


def test_unknown_api_is_a_generation_failure_with_an_exact_note():
    results = [res("POST /v2/checkout"), res("POST /v2/gift-cards", group="suggested")]
    out = check_answer(AgentAnswer(kind="search", headline="h", items=[item("Gift", "POST /v2/gift-cards")]), results, STRONG)
    assert not out.ok and out.phase == "generation" and out.reasons == ["unknown_api"]
    assert out.notes == ["Your answer named `POST /v2/gift-cards`, which is not in the results; remove it or mark it missing."]
    missing = check_answer(AgentAnswer(kind="search", headline="h", items=[item("Gift", "POST /v2/gift-cards", missing=True)]),
                           results, STRONG)
    assert missing.ok  # a needed API marked missing is fine


def test_file_names_and_paths_are_flagged():
    results = [res("POST /v2/checkout")]
    for text in ("See acme-openapi.json.", "In checkout-flow.md", "/Users/you/docs/x", "C:\\docs\\x"):
        out = check_answer(AgentAnswer(kind="question", headline=text), results, STRONG)
        assert out.reasons == ["file_name"] and out.phase == "generation", text
    detail = check_answer(AgentAnswer(kind="search", headline="h", items=[item("Pay", "POST /v2/checkout", detail="per spec.yaml")]),
                          results, STRONG)
    assert detail.reasons == ["file_name"]


def test_items_on_unrelated_and_no_choices():
    out = check_answer(AgentAnswer(kind="unrelated", headline="I can only help with your backend APIs.",
                                   items=[item("x", None)]), [], RetrievalSignals())
    assert out.reasons == ["items_on_unrelated"]
    clar = check_answer(AgentAnswer(kind="clarify", headline="Which?", choices=["one"]), [], RetrievalSignals())
    assert clar.reasons == ["no_choices"] and clar.phase == "generation"
    assert check_answer(AgentAnswer(kind="unrelated", headline="I can only help with your backend APIs."), [], RetrievalSignals()).ok
    assert check_answer(AgentAnswer(kind="no_answer", headline="Nothing found."), [], RetrievalSignals()).ok


def test_weak_results_is_retrieval_and_generation_wins():
    weak = check_answer(AgentAnswer(kind="question", headline="It pays."), [], RetrievalSignals(searched=True))
    assert weak.reasons == ["weak_results"] and weak.phase == "retrieval"
    both = check_answer(AgentAnswer(kind="search", headline="h", items=[item("x", "GET /nope")]), [],
                        RetrievalSignals(searched=True))
    assert both.reasons == ["unknown_api", "weak_results"] and both.phase == "generation"
    some = check_answer(AgentAnswer(kind="question", headline="h"), [res("GET /a")], RetrievalSignals(strong_hits=0, searched=True))
    assert some.reasons == ["weak_results"]  # results exist but no hit reached the similarity floor


def test_signals_from_tool_results():
    sig = signals_from_tools([
        ("search_knowledge_base", {"results": [{"weak": True}, {"weak": False}], "no_good_match": False}),
        ("search_knowledge_base", {"results": [{"weak": False}], "no_good_match": True}),
        ("find_api", {"results": [{"id": "x"}]}),
        ("other", {"results": [{"weak": False}]}),
    ])
    assert sig.searched and sig.strong_hits == 2
    assert signals_from_tools([]).searched is False


def test_api_paths_that_look_like_files_are_not_file_names():
    results = [res("GET /openapi.json"), res("GET /home/feed")]
    out = check_answer(AgentAnswer(kind="question", headline="GET /openapi.json returns the spec; GET /home/feed the feed."),
                       results, STRONG)
    assert out.ok


def test_scrub_keeps_api_paths_and_lines():
    from core.agent.answer import scrub

    text = "Use GET /openapi.json (see acme-openapi.json).\nOwned by Storefront, per C:\\docs\\team.md."
    assert scrub(text, ["/openapi.json"]) == "Use GET /openapi.json.\nOwned by Storefront, per"


def test_build_answer_always_removes_file_names():
    data = build_answer(AgentAnswer(kind="search", headline="Checkout, see checkout-flow.md.", warnings=["per spec.yaml"],
                                    items=[item("Pay (acme-openapi.json)", "POST /v2/checkout", detail="from /Users/you/x.txt")]),
                        [res("POST /v2/checkout")])
    dumped = data.model_dump_json()
    assert ".md" not in dumped and ".json" not in dumped and ".yaml" not in dumped and "/Users/" not in dumped
    assert data.headline == "Checkout, see." and data.items[0].label == "Pay"


# ---- replacements (replaced_by) ------------------------------------------------------------------------------------

DEP = [res("GET /v2/payments/cards", status="deprecated", group="docs"), res("POST /v2/checkout")]


def test_replacement_only_named_in_a_deprecation_note_is_not_an_unknown_api():
    # only as replaced_by
    ans = AgentAnswer(kind="question", headline="Cards is deprecated.", items=[
        item("Cards", "GET /v2/payments/cards", replaced_by="GET /v2/payment-methods")])
    assert check_answer(ans, DEP, STRONG).ok
    # also as its own item next to the deprecated one: folded away, not unknown and not shown as an item
    dup = AgentAnswer(kind="question", headline="Cards is deprecated.", items=[
        item("Cards", "GET /v2/payments/cards", replaced_by="GET /v2/payment-methods"),
        item("Payment methods", "GET /v2/payment-methods", detail="the new list")])
    assert check_answer(dup, DEP, STRONG).ok
    data = build_answer(dup, DEP)
    assert [i.api_key for i in data.items] == ["GET /v2/payments/cards"]
    assert data.items[0].replaced_by == "GET /v2/payment-methods"
    # its own item whose detail says it replaces the found deprecated API (no replaced_by set): folded into it
    said = AgentAnswer(kind="question", headline="Cards is deprecated.", items=[
        item("Cards", "GET /v2/payments/cards"),
        item("Payment methods", "GET /v2/payment-methods", detail="replaces the cards endpoint")])
    assert check_answer(said, DEP, STRONG).ok
    data = build_answer(said, DEP)
    assert [(i.api_key, i.replaced_by) for i in data.items] == [("GET /v2/payments/cards", "GET /v2/payment-methods")]
    assert data.warnings == ["GET /v2/payments/cards is deprecated; use GET /v2/payment-methods instead."]


def test_an_invented_item_is_still_unknown():
    # "replaces" with no found deprecated API, or a headline claim, does not excuse an invented item
    ans = AgentAnswer(kind="search", headline="Gift cards replaces checkout.", items=[
        item("Pay", "POST /v2/checkout"), item("Gift cards", "POST /v2/gift-cards", detail="replaces checkout")])
    assert check_answer(ans, DEP, STRONG).reasons == ["unknown_api"]


def test_replaced_by_is_scrubbed_and_checked_for_file_names():
    def built(value):
        return build_answer(AgentAnswer(kind="question", headline="h", items=[
            item("Cards", "GET /v2/payments/cards", replaced_by=value)]), DEP).items[0].replaced_by

    assert built("see payments.md") is None
    assert built("payment-methods") is None  # prose, not an API
    assert built("POST /v2/x") == "POST /v2/x"
    assert built("post  /v2/checkout") == "POST /v2/checkout"  # a found API, as the results write it
    assert built("GET /v3/spec.yaml") is None
    bad = AgentAnswer(kind="question", headline="h", items=[item("Cards", "GET /v2/payments/cards", replaced_by="foo.yaml")])
    result = check_answer(bad, DEP, STRONG)
    assert result.reasons == ["file_name"] and "`foo.yaml`" in result.notes[0]
    data = build_answer(bad, DEP)
    assert "foo.yaml" not in data.model_dump_json()


def test_not_covered_line_has_no_doubled_periods():
    data = build_answer(AgentAnswer(kind="search", headline="h", not_covered=["Refunds.", "Gift cards", "More..."]), [])
    assert data.not_covered == ["Refunds.", "Gift cards", "More..."]  # the data keeps them as written
    assert "Not covered: Refunds; Gift cards; More..." in answer_to_text(data).splitlines()


# ---- answers about things that are not APIs (teams, rules): grounded in strong passages, no API result --------------

def test_strong_hits_without_api_results_pass_the_check():
    # a list of teams lives in a plain document: strong passages, but no chunk names an API, so no ResultData
    ans = AgentAnswer(kind="search", headline="The knowledge base lists 5 teams.",
                      items=[item("Storefront team", None), item("Payments team", None)])
    assert check_answer(ans, [], STRONG).ok
    assert check_answer(ans, [], RetrievalSignals(strong_hits=0, searched=True)).reasons == ["weak_results"]


def test_keyless_items_with_strong_retrieval_are_not_weak():
    ans = AgentAnswer(kind="search", headline="5 teams.", items=[item("Storefront team", None)])
    assert build_answer(ans, [], retrieval_weak=False).confidence == "strong"
    assert build_answer(ans, [], retrieval_weak=True).confidence == "weak"
    named = AgentAnswer(kind="search", headline="h", items=[item("Gift", "POST /v2/gift-cards")])
    assert build_answer(named, [res("GET /a")], retrieval_weak=False).confidence == "weak"  # unmatched API stays weak
