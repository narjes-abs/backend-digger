import dataclasses
import re
from types import SimpleNamespace

import pytest
from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings

from core.config import get_settings
from core.retrieval import Stores
from core.storage import ChromaVectorStore, SQLiteKeywordStore
from core.tools import (
    ALL_TOOLS,
    find_api,
    search_knowledge_base,
    suggest_missing_api,
    who_owns,
)

CHUNKS = {
    "api:0": ("POST /v2/checkout\nsummary: Pay for the cart and create the order.",
              {"source": "api.json", "location": "paths./v2/checkout.post", "method": "POST", "path": "/v2/checkout",
               "api_key": "POST /v2/checkout", "team": "orders", "status": "active"}),
    "api:1": ("POST /v2/payments/{paymentId}/refunds\nsummary: Refund money to the stored credit card of a payment.",
              {"source": "api.json", "location": "paths./v2/payments/{paymentId}/refunds.post", "method": "POST",
               "path": "/v2/payments/{paymentId}/refunds", "api_key": "POST /v2/payments/{paymentId}/refunds",
               "team": "payments", "status": "active"}),
    "api:2": ("GET /v2/payments/cards\nsummary: List the saved cards of a customer.",
              {"source": "api.json", "location": "paths./v2/payments/cards.get", "method": "GET",
               "path": "/v2/payments/cards", "api_key": "GET /v2/payments/cards", "team": "payments",
               "status": "deprecated"}),
    "api:3": ("DELETE /v2/payments/cards\nsummary: Remove a saved card.",
              {"source": "api.json", "location": "paths./v2/payments/cards.delete", "method": "DELETE",
               "path": "/v2/payments/cards", "api_key": "DELETE /v2/payments/cards", "team": "payments"}),
    "doc:0": ("Owner team: Storefront. The client calls `POST /v2/checkout` after the cart is built; `POST /v2/checkout/sessions` is separate.",
              {"source": "checkout-flow.md", "type": "md", "location": "document", "team": "Storefront",
               "apis_mentioned": "POST /v2/checkout,POST /v2/checkout/sessions"}),
    "faq:0": ("Shipping takes three days inside the country and a week abroad.",
              {"source": "faq.md", "location": "Shipping", "team": "logistics"}),
}

STRICT = dataclasses.replace(get_settings(), min_similarity=0.95)  # fake embeddings: unknown words are not "near"

CONCEPTS = [
    {"refund", "reimburse", "return", "money"},
    {"card", "cards", "credit", "stored", "saved"},
    {"checkout", "pay", "cart", "order"},
    {"shipping", "delivery", "days"},
]


class ConceptEmbeddings(Embeddings):
    def embed_documents(self, texts):
        return [self.embed_query(t) for t in texts]

    def embed_query(self, text):
        words = set(re.findall(r"[a-z]+", text.lower()))
        v = [float(len(words & c)) for c in CONCEPTS]
        v = v if any(v) else [0.01] * len(CONCEPTS)
        norm = sum(x * x for x in v) ** 0.5
        return [x / norm for x in v]


@pytest.fixture
def stores(tmp_data_dir):
    vec = ChromaVectorStore(ConceptEmbeddings(), tmp_data_dir / "chroma", "chunks_tools")
    kw = SQLiteKeywordStore(tmp_data_dir / "kw.sqlite")
    ids = list(CHUNKS)
    vec.upsert_documents([Document(page_content=CHUNKS[i][0], metadata=CHUNKS[i][1]) for i in ids], ids)
    kw.upsert(ids, [CHUNKS[i][0] for i in ids], [CHUNKS[i][1] for i in ids])
    yield Stores(vec, kw)
    kw.close()


def test_registry_has_six_documented_tools():
    assert [t.name for t in ALL_TOOLS] == ["search_knowledge_base", "find_api", "who_owns", "suggest_missing_api",
                                           "list_sources", "ask_llm"]
    for t in ALL_TOOLS:
        assert len(t.description) > 150
    assert "query" in ALL_TOOLS[0].args and ALL_TOOLS[0].args["filters"]["description"]


def test_find_api_exact_hit(stores):
    out = find_api("POST /v2/checkout", stores=stores)
    assert out["ok"] and out["found"] and out["matched_on"] == "api_key"
    assert [r["api_key"] for r in out["results"]] == ["POST /v2/checkout"]
    assert out["results"][0]["team"] == "orders"


def test_find_api_path_only_lists_all_methods(stores):
    out = find_api("/v2/payments/cards", stores=stores)
    assert {r["method"] for r in out["results"]} == {"GET", "DELETE"}


def test_find_api_wrong_method_falls_back_to_path(stores):
    out = find_api("PUT /v2/checkout", stores=stores)
    assert out["found"] and out["matched_on"] == "path" and "No entry for PUT /v2/checkout" in out["note"]


def test_find_api_not_found(stores):
    out = find_api("POST /v2/nothing", stores=stores)
    assert out["ok"] and out["found"] is False and out["results"] == [] and "message" in out


def test_find_api_no_endpoint_in_input(stores):
    out = find_api("refunds", stores=stores)
    assert out["found"] is False and "search_knowledge_base" in out["message"]


def test_who_owns_from_metadata(stores):
    out = who_owns("POST /v2/payments/{paymentId}/refunds", stores=stores)
    assert out["ok"] and out["teams"][0]["team"] == "payments"
    assert out["teams"][0]["evidence"][0]["api_key"] == "POST /v2/payments/{paymentId}/refunds"


def test_who_owns_topic(stores):
    out = who_owns("shipping days delivery", stores=stores)
    assert out["teams"][0]["team"] == "logistics"


def test_who_owns_unknown(stores):
    out = who_owns("zzzz qqqq", stores=stores, settings=STRICT)
    assert out["ok"] and out["teams"] == [] and "message" in out


def test_search_returns_compact_results(stores):
    out = search_knowledge_base("reimburse money to a stored credit card", stores=stores)
    assert out["ok"] and out["mode"] == "hybrid"
    top = out["results"][0]
    assert top["api_key"] == "POST /v2/payments/{paymentId}/refunds"
    assert set(top) == {"id", "source", "location", "api_key", "team", "score", "weak", "snippet"}
    assert len(top["snippet"]) <= 200


def test_search_filters_and_mode(stores):
    out = search_knowledge_base("saved card", mode="keyword", filters={"status": "deprecated"}, stores=stores)
    assert [r["id"] for r in out["results"]] == ["api:2"]
    out = search_knowledge_base("card", filters={"team": "logistics"}, stores=stores)
    assert all(r["team"] == "logistics" for r in out["results"])


def test_search_errors_are_readable(stores):
    assert search_knowledge_base("x", mode="nonsense", stores=stores)["ok"] is False
    bad = search_knowledge_base("x", filters={"color": "red"}, stores=stores)
    assert bad["ok"] is False and "unknown filter" in bad["error"]
    assert search_knowledge_base("  ", stores=stores)["ok"] is False


def test_suggest_missing_api_refund_to_saved_card(stores):
    out = suggest_missing_api("refund to a saved card with instant payout", stores=stores)
    assert out["ok"]
    keys = [n["api_key"] for n in out["near_apis"]]
    assert "POST /v2/payments/{paymentId}/refunds" in keys
    assert any("cards" in k for k in keys)
    assert {"instant", "payout"} <= set(out["missing_terms"])
    assert {"refund", "saved", "card"} <= set(out["covered_terms"])
    assert "payments" in out["shared_domain"]
    assert out["near_apis"][0]["score"] > 0 and "weak" in out["near_apis"][0]


def test_suggest_missing_api_enough_info_when_covered(stores):
    out = suggest_missing_api("refund to a saved card", stores=stores)
    assert out["missing_terms"] == [] and out["enough_info"] is True


def test_suggest_missing_api_not_enough_when_nothing_near(stores):
    out = suggest_missing_api("zzzz qqqq wwww", stores=stores, settings=STRICT)
    assert out["ok"] and out["enough_info"] is False and out["near_apis"] == []
    assert out["missing_terms"] == ["zzzz", "qqqq", "wwww"]


def test_tool_wrappers_call_the_pure_functions(monkeypatch, stores):
    import core.tools._common as common

    monkeypatch.setattr(common, "_default", stores)
    ALL = {t.name: t for t in ALL_TOOLS}
    assert ALL["find_api"].invoke({"method_or_path": "POST /v2/checkout"})["found"] is True
    assert ALL["who_owns"].invoke({"api_or_topic": "POST /v2/checkout"})["teams"][0]["team"] == "orders"
    assert ALL["search_knowledge_base"].invoke({"query": "checkout order"})["ok"] is True
    assert ALL["suggest_missing_api"].invoke({"feature": "refund saved card"})["ok"] is True


def test_who_owns_exact_api_also_uses_chunks_that_mention_it(stores):
    out = who_owns("POST /v2/checkout", stores=stores)
    teams = {t["team"]: t for t in out["teams"]}
    assert set(teams) == {"orders", "Storefront"}
    ev = teams["Storefront"]["evidence"][0]
    assert ev["id"] == "doc:0" and ev["api_key"] == "POST /v2/checkout" and ev["score"] == 1.0


def test_who_owns_mention_must_match_the_whole_api(stores):
    assert stores.keyword.by_mention("POST /v2/checkout/sessions")[0][0] == "doc:0"
    assert stores.keyword.by_mention("POST /v2/check") == []
    assert [r[0] for r in stores.keyword.by_mention("POST /v2/checkout")] == ["doc:0"]


def test_keyword_store_get_many(stores):
    got = stores.keyword.get_many(["api:0", "nope", "api:0"])
    assert list(got) == ["api:0"] and got["api:0"][1]["api_key"] == "POST /v2/checkout"


def test_suggest_enough_info_needs_two_strong_apis_or_one_close(stores):
    one_weak_pair = suggest_missing_api("saved card", stores=stores)  # card chunks are near and strong
    assert sum(1 for n in one_weak_pair["near_apis"] if not n["weak"]) >= 2 and one_weak_pair["enough_info"] is True
    assert suggest_missing_api("zzzz qqqq", stores=stores, settings=STRICT)["enough_info"] is False


def test_suggest_enough_info_rule_unit(stores, monkeypatch):
    import importlib

    mod = importlib.import_module("core.tools.suggest_missing_api")  # the package re-exports a function of that name

    def fake(near):
        return SimpleNamespace(hits={"hybrid": near}, modes=["hybrid"])

    def mkhit(key, score, weak):
        from core.retrieval.search import Hit

        return Hit(id=key, source="s", location="l", snippet="x", metadata={"api_key": key}, raw_score=score, score=score,
                   rank=1, weak=weak)

    for near, expected in [([mkhit("GET /a", 0.4, False)], False), ([mkhit("GET /a", 0.65, False)], True),
                           ([mkhit("GET /a", 0.4, False), mkhit("GET /b", 0.35, False)], True),
                           ([mkhit("GET /a", 0.9, True), mkhit("GET /b", 0.8, True)], False)]:
        monkeypatch.setattr(mod, "search", lambda *a, _n=near, **k: fake(_n))
        assert mod.suggest_missing_api("anything", stores=stores)["enough_info"] is expected


def test_suggest_proposal_only_when_enough_and_valid(stores):
    ok = suggest_missing_api("refund to a saved card", "post /v2/payouts", stores=stores)
    assert ok["enough_info"] and ok["proposal"] == {"method": "POST", "path": "/v2/payouts"}
    assert suggest_missing_api("refund to a saved card", "payouts please", stores=stores)["proposal"] is None
    assert suggest_missing_api("zzzz qqqq", "POST /v2/x", stores=stores, settings=STRICT)["proposal"] is None
    assert "id" in ok["near_apis"][0]
