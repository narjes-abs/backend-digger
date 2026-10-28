import dataclasses
import re

import pytest
from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings

from core.config import get_settings
from core.retrieval import SearchMode, Stores, search
from core.storage import ChromaVectorStore, SQLiteKeywordStore

CHUNKS = {
    "api:0": ("POST /v2/checkout\nsummary: Pay for the cart and create the order.",
              {"source": "api.json", "location": "paths./v2/checkout", "method": "POST", "path": "/v2/checkout", "api_key": "POST /v2/checkout", "team": "orders"}),
    "api:1": ("POST /v2/payments/{paymentId}/refunds\nsummary: Return money to the stored credit card of a payment.",
              {"source": "api.json", "location": "paths./v2/payments", "method": "POST", "path": "/v2/payments/{paymentId}/refunds", "api_key": "POST /v2/payments/{paymentId}/refunds", "team": "payments"}),
    "faq:0": ("Customers can add a saved card in the app. Saved cards are listed in settings.",
              {"source": "faq.md", "location": "Cards", "team": "payments"}),
    "faq:1": ("Shipping takes three days inside the country and a week abroad.",
              {"source": "faq.md", "location": "Shipping", "team": "logistics"}),
}

# tiny concept embedding: synonyms share a dimension, so a paraphrase lands near its target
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
        return [x / norm for x in v]  # unit length, so cosine = 1 - squared_L2 / 2


@pytest.fixture
def stores(tmp_data_dir):
    emb = ConceptEmbeddings()
    vec = ChromaVectorStore(emb, tmp_data_dir / "chroma", "chunks_test")
    kw = SQLiteKeywordStore(tmp_data_dir / "kw.sqlite")
    ids = list(CHUNKS)
    docs = [Document(page_content=CHUNKS[i][0], metadata=CHUNKS[i][1]) for i in ids]
    vec.upsert_documents(docs, ids)
    kw.upsert(ids, [CHUNKS[i][0] for i in ids], [CHUNKS[i][1] for i in ids])
    yield Stores(vec, kw)
    kw.close()


def ids(report, mode):
    return [h.id for h in report.hits[mode]]


def test_keyword_finds_exact_endpoint(stores):
    r = search("POST /v2/checkout", ["keyword"], stores=stores)
    assert ids(r, "keyword")[0] == "api:0"
    assert r.modes == ["keyword"]


def test_semantic_finds_paraphrase(stores):
    r = search("reimburse money to a stored credit card", ["semantic"], stores=stores)
    assert ids(r, "semantic")[0] == "api:1"
    top = r.hits["semantic"][0]
    assert top.score == pytest.approx(1 - top.raw_score / 2)  # absolute cosine, not min-max
    assert 0.5 < top.score <= 1.0


def test_hybrid_contains_both_and_contributions(stores):
    # keyword side: exact path; semantic side: paraphrase words
    r = search("POST /v2/checkout reimburse money stored credit card", ["hybrid"], stores=stores)
    got = ids(r, "hybrid")
    assert "api:0" in got and "api:1" in got
    for h in r.hits["hybrid"]:
        assert set(h.contributions) <= {"semantic", "keyword"} and h.contributions
    assert all(0 < h.score <= 1 for h in r.hits["hybrid"])
    top = r.hits["hybrid"][0]
    assert top.score == pytest.approx(top.raw_score / (1 / 61))  # fused / max possible (weights sum to 1)
    assert [h.rank for h in r.hits["hybrid"]] == list(range(1, len(got) + 1))


def test_hybrid_reuses_lists_and_reports_overlap_and_summary(stores):
    r = search("POST /v2/checkout reimburse money stored credit card", ["semantic", "keyword", "hybrid"], stores=stores)
    assert r.modes == ["semantic", "keyword", "hybrid"]
    kw = set(ids(r, "keyword"))
    strong = {h.id for h in r.hits["semantic"] if not h.weak}
    assert set(r.overlap) == strong & kw and r.overlap
    s = r.summary
    assert s.hits_per_mode == {m: len(h) for m, h in r.hits.items()}
    assert s.overlap_count == len(r.overlap)
    assert s.fastest_mode in r.ms and r.ms[s.fastest_mode] == min(r.ms.values())
    assert s.top_source_per_mode["keyword"] == "api.json"
    # hybrid contributions match the per-mode lists
    for h in r.hits["hybrid"]:
        for mode, rank in h.contributions.items():
            assert ids(r, mode)[rank - 1] == h.id


def test_no_double_search(stores, monkeypatch):
    calls = []
    import importlib

    s = importlib.import_module("core.retrieval.search")

    orig = s.semantic_search
    monkeypatch.setattr(s, "semantic_search", lambda *a, **kw: calls.append(1) or orig(*a, **kw))
    search("checkout card", ["semantic", "hybrid"], stores=stores)
    assert len(calls) == 1


def test_filters_work_for_both_stores(stores):
    r = search("card payment refund", ["semantic", "keyword"], filters={"team": "payments"}, stores=stores)
    for mode in ("semantic", "keyword"):
        assert r.hits[mode] and all(h.metadata["team"] == "payments" for h in r.hits[mode])
    r = search("card payment refund", ["semantic", "keyword"], filters={"team": "payments", "method": "POST"}, stores=stores)
    for mode in ("semantic", "keyword"):
        assert ids(r, mode) == ["api:1"]


def test_snippet_is_capped(stores):
    stores.keyword.upsert(["long:0"], ["zebra " * 200], [{"source": "long.md"}])
    r = search("zebra", ["keyword"], stores=stores)
    assert len(r.hits["keyword"][0].snippet) == 300


def test_k_limits_hits(stores):
    r = search("card", ["semantic", "keyword", "hybrid"], k=1, stores=stores)
    assert all(len(h) <= 1 for h in r.hits.values())


def test_default_mode_and_errors(stores):
    assert search("checkout", stores=stores).modes == ["hybrid"]
    with pytest.raises(ValueError):
        search("", stores=stores)
    with pytest.raises(ValueError):
        search("x", ["fuzzy"], stores=stores)
    with pytest.raises(ValueError):
        search("x", filters={"color": "red"}, stores=stores)


def test_disabled_mode_rejected(stores, monkeypatch):
    monkeypatch.setenv("RETRIEVAL_MODES", "semantic")
    with pytest.raises(ValueError, match="not enabled"):
        search("x", [SearchMode.KEYWORD], stores=stores)


def test_empty_results_are_fine(stores):
    r = search("!!!", ["keyword", "hybrid"], stores=stores)
    assert r.hits["keyword"] == [] and r.summary.top_source_per_mode["keyword"] is None


def test_one_log_line_per_search(stores, tmp_data_dir, monkeypatch):
    monkeypatch.setenv("LOGS_DIR", str(tmp_data_dir / "logs"))
    from core.logs import reset_loggers

    reset_loggers()
    search("q" * 200, ["keyword"], stores=stores)
    reset_loggers()
    lines = (tmp_data_dir / "logs" / "retrieval.log").read_text().strip().splitlines()
    assert len(lines) == 1 and "q" * 80 in lines[0] and "q" * 81 not in lines[0]


def test_a_user_question_is_logged_as_one_short_line(stores, tmp_data_dir, monkeypatch):
    """The 80-character guard-log policy for a chat question (source=user): whitespace collapsed, then cut."""
    monkeypatch.setenv("LOGS_DIR", str(tmp_data_dir / "logs"))
    from core.logs import reset_loggers
    from core.logs.run_context import run_context

    reset_loggers()
    with run_context("s-user", "Search", "user"):
        search("which   endpoint\n\ncreates an order " + "x" * 100, ["keyword"], stores=stores)
    reset_loggers()
    line = (tmp_data_dir / "logs" / "retrieval.log").read_text().strip().splitlines()[-1]
    assert "q='which endpoint creates an order xxx" in line and "\\n" not in line and "x" * 64 not in line
    assert "source=user" in line


def test_settings_defaults():
    s = get_settings()
    assert s.retrieval_k == 8 and s.fusion_weight == 0.5 and s.retrieval_default_mode == "hybrid"


def test_keyword_score_is_relative_to_best_and_keeps_raw(stores):
    hits = search("card saved", ["keyword"], stores=stores).hits["keyword"]
    assert hits[0].score == 1.0
    for h in hits:
        assert h.score == pytest.approx(h.raw_score / hits[0].raw_score)
    assert len(hits) > 1 and hits[-1].score > 0


def test_weak_semantic_hits_marked_and_ignored_by_hybrid(stores):
    r = search("shipping delivery", ["semantic", "hybrid"], stores=stores)
    sem = {h.id: h for h in r.hits["semantic"]}
    assert not sem["faq:1"].weak and sem["faq:1"].score > 0.9
    assert any(h.weak for h in sem.values())  # unrelated chunks stay in the list, marked
    assert all(h.score < 0.30 for h in sem.values() if h.weak)
    for h in r.hits["hybrid"]:
        assert "semantic" not in h.contributions or not sem[h.id].weak


def test_no_good_match(stores):
    strict = dataclasses.replace(get_settings(), min_similarity=0.999)
    r = search("zzz qqq", ["semantic", "keyword", "hybrid"], stores=stores, settings=strict)
    assert r.summary.no_good_match is True
    assert search("shipping delivery", ["semantic"], stores=stores).summary.no_good_match is False


def test_exact_api_boost(stores):
    stores.keyword.upsert(["flow:0"], ["Checkout flow: the client calls POST /v2/checkout, then POST /v2/checkout again if retried. checkout checkout"],
                          [{"source": "checkout-flow.md"}])
    for q in ("POST /v2/checkout", "how do I call POST /v2/checkout?", "/v2/checkout"):
        r = search(q, ["keyword", "hybrid"], stores=stores)
        top = r.hits["keyword"][0]
        assert top.id == "api:0" and top.exact_match
        assert not any(h.exact_match for h in r.hits["keyword"][1:])
        assert r.hits["hybrid"][0].id == "api:0" and r.hits["hybrid"][0].exact_match
    r = search("GET /v2/checkout", ["keyword"], stores=stores)  # wrong method: no exact match
    assert not any(h.exact_match for h in r.hits["keyword"])
