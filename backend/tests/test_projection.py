import numpy as np
import pytest
from fastapi.testclient import TestClient
from langchain_core.documents import Document
from langchain_core.embeddings import DeterministicFakeEmbedding

from core.retrieval.projection import (
    Projection,
    build_projection,
    duplicate_pairs,
    fit_pca,
    get_projector,
    neighbour_pairs,
)
from core.storage import ChromaVectorStore, SQLiteKeywordStore, SQLiteRecordStore


def _blobs():
    rng = np.random.default_rng(0)
    a = rng.normal(size=(1, 8)) * 5
    b = rng.normal(size=(1, 8)) * 5
    return np.vstack([a + rng.normal(size=(6, 8)) * 0.1, b + rng.normal(size=(6, 8)) * 0.1])


def test_pca_shapes_scale_and_variance():
    fit = fit_pca(_blobs())
    assert fit["xy"].shape == (12, 2)
    assert np.abs(fit["xy"]).max() == pytest.approx(1.0)
    assert 0.0 < fit["explained"] <= 1.0
    assert fit["xy"][:6, 0].mean() * fit["xy"][6:, 0].mean() < 0  # two clusters sit on opposite sides of axis 1


def test_pca_degenerate_inputs():
    one = fit_pca(np.array([[1.0, 2.0, 3.0]]))
    assert one["xy"].tolist() == [[0.0, 0.0]] and one["explained"] == 0.0
    same = fit_pca(np.ones((3, 4)))
    assert np.isfinite(same["xy"]).all()


def test_duplicate_pairs():
    v = np.array([[1.0, 0, 0], [0.999, 0.01, 0], [0, 1.0, 0], [0, 0.0, 1.0]])
    pairs = duplicate_pairs(v)
    assert [(i, j) for i, j, _ in pairs] == [(0, 1)]
    assert pairs[0][2] >= 0.97
    assert duplicate_pairs(v[:1]) == []


def test_a_chunk_with_three_copies_gives_each_pair_once():
    """k copies of one chunk are k(k-1)/2 pairs, each listed once (never also as (j, i)); the map payload names each pair once too.
    The Data sources screen turns these pairs into one row per extra copy, so it relies on this."""
    v = np.array([[1.0, 0, 0], [1.0, 0, 0], [1.0, 0, 0], [0, 1.0, 0]])
    pairs = duplicate_pairs(v)
    assert sorted((i, j) for i, j, _ in pairs) == [(0, 1), (0, 2), (1, 2)]
    proj = build_projection(["a", "b", "c", "d"], v, ["t"] * 4, [{}] * 4)
    keys = [tuple(sorted((d["a"], d["b"]))) for d in proj.public()["duplicates"]]
    assert sorted(keys) == [("a", "b"), ("a", "c"), ("b", "c")]


def test_neighbour_pairs_topk_floor_dedupe():
    rng = np.random.default_rng(1)
    v = rng.normal(size=(30, 6))
    pairs = neighbour_pairs(v, k=2, floor=-1.0)
    assert all(i < j for i, j, _ in pairs) and len({(i, j) for i, j, _ in pairs}) == len(pairs)
    assert [c for *_, c in pairs] == sorted((c for *_, c in pairs), reverse=True)
    u = v / np.linalg.norm(v, axis=1, keepdims=True)
    s = u @ u.T
    np.fill_diagonal(s, -2)
    want = {(min(i, int(j)), max(i, int(j))) for i in range(30) for j in np.argsort(-s[i])[:2]}
    assert {(i, j) for i, j, _ in pairs} == want
    for i, j, c in pairs:
        assert c == pytest.approx(s[i, j])
    assert max(sum(1 for i, j, _ in pairs if x in (i, j)) for x in range(30)) >= 2
    hi = neighbour_pairs(v, k=2, floor=0.5)
    assert hi and all(c >= 0.5 for *_, c in hi) and len(hi) < len(pairs)
    assert neighbour_pairs(v, k=2, floor=1.1) == []


def test_neighbour_pairs_small_inputs():
    assert neighbour_pairs(np.zeros((0, 3))) == []
    assert neighbour_pairs(np.array([[1.0, 0, 0]])) == []
    two = neighbour_pairs(np.array([[1.0, 0], [1.0, 0.1]]), k=4, floor=0.0)
    assert len(two) == 1 and two[0][:2] == (0, 1)


def test_public_includes_neighbours():
    proj = build_projection([f"c{i}" for i in range(12)], _blobs(), ["t"] * 12, [{}] * 12)
    pub = proj.public()
    assert pub["neighbours"] and set(pub["neighbours"][0]) == {"a", "b", "cosine"}
    assert len(pub["neighbours"]) <= 6 * 12


def test_place_query_matches_fitted_point():
    vecs = _blobs()
    proj = build_projection([f"c{i}" for i in range(12)], vecs, ["t"] * 12, [{"source": "s"}] * 12)
    x, y = proj.place(vecs[3])
    assert (x, y) == pytest.approx((proj.points[3]["x"], proj.points[3]["y"]), abs=1e-4)


def test_points_have_fields_and_short_snippet():
    proj = build_projection(["a", "b"], np.array([[1.0, 0], [0, 1.0]]), ["x" * 500, "hi"],
                            [{"source": "s.json", "team": "orders", "indexed_at": "2026-01-01T00:00:00Z"}, {}])
    p = proj.points[0]
    assert len(p["snippet"]) <= 160 and p["team"] == "orders" and p["status"] is None
    assert proj.points[1]["source"] is None


def test_points_carry_chunk_index_when_it_is_a_number():
    proj = build_projection(["a", "b", "c", "d"], np.eye(4), ["t"] * 4,
                            [{"chunk_index": 7}, {"chunk_index": 0}, {"chunk_index": "x"}, {}])
    assert [p["chunk_index"] for p in proj.points] == [7, 0, None, None]


def test_projector_caches_until_the_index_changes(tmp_data_dir):
    store = ChromaVectorStore(DeterministicFakeEmbedding(size=16), tmp_data_dir / "c", "tmp_vecs")
    docs = [Document(page_content=f"chunk {i}", metadata={"source": "a", "indexed_at": "2026-01-01"}) for i in range(4)]
    store.upsert_documents(docs, [f"id{i}" for i in range(4)])
    pr = get_projector(store)
    first = pr.get()
    assert pr.get() is first
    store.upsert_documents([Document(page_content="new", metadata={"source": "a", "indexed_at": "2026-02-01"})], ["id9"])
    second = pr.get()
    assert second is not first and len(second.ids) == 5
    x, y = pr.project_query("hello")
    assert -5 < x < 5 and -5 < y < 5


def test_empty_store(tmp_data_dir):
    store = ChromaVectorStore(DeterministicFakeEmbedding(size=16), tmp_data_dir / "c", "tmp_vecs")
    pr = get_projector(store)
    assert pr.get().public() == {"points": [], "duplicates": [], "neighbours": [], "explained": 0.0}
    with pytest.raises(ValueError):
        pr.project_query("x")


@pytest.fixture
def client(tmp_data_dir, monkeypatch):
    db = tmp_data_dir / "db"
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    monkeypatch.setenv("MIN_SIMILARITY", "0")
    monkeypatch.setenv("DATA_DIR", str(tmp_data_dir))
    monkeypatch.setenv("DB_DIR", str(db))
    vec = ChromaVectorStore(DeterministicFakeEmbedding(size=256), db / "chroma", "chunks_fake")
    kw = SQLiteKeywordStore(db / "keywords_fake.sqlite")
    for i, text in enumerate(["POST /v2/checkout pay", "GET /v2/cart items", "error E-4012 card declined"]):
        meta = {"source": f"s{i}.json", "team": "orders", "type": "json", "indexed_at": "2026-01-01T00:00:00Z"}
        vec.upsert_documents([Document(page_content=text, metadata=meta)], [f"s{i}:0"])
        kw.upsert([f"s{i}:0"], [text], [meta])
    kw.close()
    SQLiteRecordStore(db / "records_fake.sqlite").close()
    from api.app import create_app

    with TestClient(create_app(), raise_server_exceptions=False) as c:
        yield c


def test_api_map_query_chunk(client):
    m = client.get("/vectors/map").json()
    assert len(m["points"]) == 3 and set(m) == {"points", "duplicates", "neighbours", "explained"}
    assert {"id", "x", "y", "source", "type", "team", "status", "api_key", "indexed_at", "snippet"} <= set(m["points"][0])
    r = client.post("/vectors/query", json={"query": "POST /v2/checkout", "mode": "semantic", "k": 2})
    assert r.status_code == 200, r.text
    q = r.json()
    assert q["mode"] == "semantic" and len(q["top"]) == 2 and isinstance(q["x"], float)
    assert client.post("/vectors/query", json={"query": "POST /v2/checkout"}).json()["mode"] == "hybrid"
    c = client.get("/vectors/chunk", params={"id": "s0:0"}).json()
    assert c["text"].startswith("POST") and c["metadata"]["team"] == "orders"
    assert client.get("/vectors/chunk", params={"id": "nope"}).status_code == 404
    assert client.post("/vectors/query", json={"query": ""}).status_code == 422


def test_duplicates_are_capped_per_chunk():
    v = np.tile(np.array([[1.0, 0.0, 0.0]]), (40, 1))  # 40 identical chunks: 780 pairs without a cap
    pairs = duplicate_pairs(v, max_per_chunk=3)
    assert len(pairs) <= 40 * 3
    count = np.zeros(40, dtype=int)
    for i, j, _ in pairs:
        count[i] += 1
        count[j] += 1
    assert count.min() >= 1  # every chunk that has a duplicate is still marked


def test_cap_keeps_the_most_similar_pair():
    v = np.array([[1.0, 0, 0], [0.999, 0.05, 0], [0.99, 0.14, 0], [0.98, 0.2, 0]])
    pairs = duplicate_pairs(v, threshold=0.9, max_per_chunk=1)
    assert pairs[0][:2] == (0, 1)


def test_projection_is_built_outside_the_lock(monkeypatch):
    from core.retrieval import projection as proj

    emb = DeterministicFakeEmbedding(size=8)

    class Store:
        def snapshot(self, with_vectors=True, with_documents=True):
            out = {"ids": ["a", "b"], "documents": ["x", "y"], "metadatas": [{"indexed_at": "1"}, {"indexed_at": "1"}]}
            if with_vectors:
                out["embeddings"] = [emb.embed_query("x"), emb.embed_query("y")]
            return out

    p = proj.VectorProjector(Store())
    held = []
    real = proj.build_projection

    def spy(*a):
        held.append(p._lock.locked())  # the cache lock must be free while the map is computed
        return real(*a)

    monkeypatch.setattr(proj, "build_projection", spy)
    assert p.get().ids == ["a", "b"] and held == [False]
    assert p.get() is p.get() and held == [False]  # cached


def test_invalidate_forces_a_rebuild_even_when_count_and_time_are_unchanged():
    from core.retrieval import projection as proj

    emb = DeterministicFakeEmbedding(size=8)

    class Store:
        def snapshot(self, with_vectors=True, with_documents=True):
            out = {"ids": ["a", "b"], "documents": ["x", "y"], "metadatas": [{"indexed_at": "1"}, {"indexed_at": "1"}]}
            if with_vectors:
                out["embeddings"] = [emb.embed_query("x"), emb.embed_query("y")]
            return out

    p = proj.VectorProjector(Store())
    first = p.get()
    assert p.get() is first  # cached while (count, newest indexed_at) is unchanged
    p.invalidate()
    assert p.get() is not first


def test_built_map_is_saved_and_a_new_projector_reads_it_instead_of_rebuilding(tmp_path):
    import core.retrieval.projection as proj

    emb = DeterministicFakeEmbedding(size=8)
    calls = []

    class Store:
        persist_dir = tmp_path / "chroma"

        def snapshot(self, with_vectors=True, with_documents=True):
            calls.append(with_vectors)
            out = {"ids": ["a", "b"], "documents": ["x", "y"], "metadatas": [{"indexed_at": "1"}, {"indexed_at": "1"}]}
            if with_vectors:
                out["embeddings"] = [emb.embed_query("x"), emb.embed_query("y")]
            return out

    first = proj.VectorProjector(Store()).get()
    assert (tmp_path / "chroma-map.json").is_file() and calls == [False, True]
    again = proj.VectorProjector(Store())  # a restart: no memory, same data
    assert again.get().public() == first.public()
    assert calls == [False, True, False]  # the second one only did the cheap freshness read
    again.invalidate()
    assert not (tmp_path / "chroma-map.json").exists()  # a remove or merge drops the saved map too


def test_pairs_inside_one_document_are_left_out_and_do_not_use_up_the_cap():
    v = np.tile(np.array([[1.0, 0.0, 0.0]]), (6, 1))  # 6 identical chunks: 3 in doc 0, 3 in doc 1
    groups = np.array([0, 0, 0, 1, 1, 1])
    pairs = duplicate_pairs(v, max_per_chunk=3, groups=groups)
    assert all(groups[i] != groups[j] for i, j, _ in pairs)
    assert len(pairs) == 9  # every cross-document pair fits: 3 per chunk
    assert len(duplicate_pairs(v, max_per_chunk=3)) < 15  # without groups the same-document pairs compete for the cap


def test_map_payload_lists_only_cross_document_pairs():
    v = np.array([[1.0, 0, 0], [1.0, 0, 0], [1.0, 0, 0], [0, 1.0, 0]])
    meta = [{"source": "a.md"}, {"source": "a.md"}, {"source": "b.md"}, {"source": "b.md"}]
    keys = sorted(tuple(sorted((d["a"], d["b"]))) for d in build_projection(["a0", "a1", "b0", "b1"], v, ["t"] * 4, meta).public()["duplicates"])
    assert keys == [("a0", "b0"), ("a1", "b0")]


def test_a_saved_map_of_an_older_version_is_not_read():
    proj = build_projection(["a", "b"], np.array([[1.0, 0, 0], [0, 1.0, 0]]), ["x", "y"], [{}, {}])
    text = proj.to_json((2, "t"))
    assert Projection.from_json(text)[1] == (2, "t")
    import json as _json
    old = _json.loads(text)
    del old["v"]
    with pytest.raises(ValueError):
        Projection.from_json(_json.dumps(old))
