from concurrent.futures import ThreadPoolExecutor

import pytest

from core.storage.keyword_store import SQLiteKeywordStore

CHUNKS = {
    "d1:0": ("Error E-4012 means the card was declined by the issuer. Ask the customer to use another card.", {"doc_id": "d1", "source": "errors.md"}),
    "d2:0": ("paths./v2/payments/{paymentId}/refunds.post\nsummary: Refund a payment\nRefunds to a saved card: see payments team.", {"doc_id": "d2", "source": "api.json", "path": "/v2/payments/{paymentId}/refunds"}),
    "d2:1": ("paths./v2/checkout.post\nsummary: Checkout a cart. Pays for the cart and creates the order.", {"doc_id": "d2", "source": "api.json", "api_key": "POST /v2/checkout"}),
    "d2:2": ("paths./v2/payments.post\nsummary: Create a payment. Charges a payment method for a cart amount.", {"doc_id": "d2", "source": "api.json"}),
    "d3:0": ("Customers can add a saved card in the app. Saved cards are listed in settings.", {"doc_id": "d3", "source": "faq.md"}),
}


@pytest.fixture
def store(tmp_data_dir):
    s = SQLiteKeywordStore(tmp_data_dir / "keywords.sqlite")
    ids = list(CHUNKS)
    s.upsert(ids, [CHUNKS[i][0] for i in ids], [CHUNKS[i][1] for i in ids])
    yield s
    s.close()


def top(store, q, **kw):
    res = store.search(q, **kw)
    return res[0][0] if res else None


def test_exact_identifiers(store):
    assert top(store, "E-4012") == "d1:0"
    assert top(store, "/v2/payments/{paymentId}/refunds") == "d2:0"
    assert top(store, "POST /v2/checkout") == "d2:1"
    assert top(store, "refund saved card") == "d2:0"


def test_camel_case_parts_match(store):
    assert top(store, "payment id refunds") == "d2:0"


def test_result_shape_and_higher_is_better(store):
    res = store.search("E-4012", k=3)
    id_, text, meta, score = res[0]
    assert id_ == "d1:0" and "declined" in text and meta["source"] == "errors.md"
    assert isinstance(score, float)
    scores = [r[3] for r in store.search("saved card", k=5)]
    assert scores == sorted(scores, reverse=True) and len(scores) >= 2


@pytest.mark.parametrize("q", ['"unbalanced', "AND OR NOT", "foo*", "a:b", "(x", "NEAR(a b)", "col:'x' -y", "", "   ", "/ - ///", "E-4012\"", "\\"])
def test_user_text_never_errors(store, q):
    assert isinstance(store.search(q), list)


def test_k_and_filter(store):
    assert len(store.search("payment", k=1)) == 1
    only = store.search("saved card", k=8, filter={"doc_id": "d3"})
    assert [r[0] for r in only] == ["d3:0"]
    assert store.search("saved card", filter={"source": "nope.md"}) == []
    assert [r[0] for r in store.search("checkout", filter={"api_key": "POST /v2/checkout"})] == ["d2:1"]


def test_filter_key_is_validated(store):
    with pytest.raises(ValueError):
        store.search("x", filter={"a'); drop table x;--": 1})


def test_upsert_replaces_same_id_and_count(store):
    assert store.count() == 5
    store.upsert(["d1:0"], ["Totally new text about invoices."], [{"doc_id": "d1"}])
    assert store.count() == 5
    assert top(store, "invoices") == "d1:0" and store.search("E-4012") == []


def test_delete_where_doc_id(store):
    store.delete_where(doc_id="d2")
    assert store.count() == 2 and store.search("checkout") == []
    with pytest.raises(ValueError):
        store.delete_where(doc_id="")


def test_length_mismatch(store):
    with pytest.raises(ValueError):
        store.upsert(["a"], ["x", "y"], [{}])


def test_default_path_uses_db_dir(tmp_data_dir, monkeypatch):
    monkeypatch.setenv("DB_DIR", str(tmp_data_dir / "db"))
    s = SQLiteKeywordStore()
    assert s.path == tmp_data_dir / "db" / "keywords.sqlite"
    s.close()


def test_survives_reopen_and_parallel_writes(tmp_data_dir):
    p = tmp_data_dir / "k.sqlite"
    s = SQLiteKeywordStore(p)

    def write(i):
        for j in range(20):
            s.upsert([f"{i}-{j}"], [f"chunk number {i} {j}"], [{"doc_id": str(i)}])

    with ThreadPoolExecutor(6) as ex:
        list(ex.map(write, range(6)))
    assert s.count() == 120
    s.close()
    s2 = SQLiteKeywordStore(p)
    assert s2.count() == 120
    s2.close()


def test_chunk_refs_give_id_doc_and_source_of_every_row(store):
    assert sorted(store.chunk_refs()) == sorted((i, m["doc_id"], m["source"]) for i, (_, m) in CHUNKS.items())
