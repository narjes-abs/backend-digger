from concurrent.futures import ThreadPoolExecutor

import pytest
from langchain_core.documents import Document
from langchain_core.embeddings import DeterministicFakeEmbedding

from core.storage import ChromaVectorStore


@pytest.fixture
def embeddings():
    return DeterministicFakeEmbedding(size=32)


@pytest.fixture
def store(tmp_data_dir, embeddings):
    return ChromaVectorStore(embeddings, persist_dir=tmp_data_dir / "chroma")


def _doc(text, doc_id="d1", **meta):
    return Document(page_content=text, metadata={"doc_id": doc_id, **meta})


def test_crud_round_trip(store):
    store.upsert_documents([_doc("hello"), _doc("world")], ids=["a", "b"])
    assert store.count() == 2
    got = store.get(["a"])
    assert got[0][0] == "a" and got[0][1].page_content == "hello"
    store.upsert_documents([_doc("hello2")], ids=["a"])
    assert store.count() == 2
    assert store.get(["a"])[0][1].page_content == "hello2"
    store.delete(["a"])
    assert store.get(["a"]) == []
    assert store.count() == 1


def test_reindex_deletes_old_chunks(store):
    store.upsert_documents(
        [_doc("one", "x"), _doc("two", "x"), _doc("other", "y")], ids=["x0", "x1", "y0"]
    )
    store.delete_where({"doc_id": "x"})
    assert store.count() == 1
    assert store.get(["y0"])


def test_similarity_search_identical_first(store):
    texts = ["alpha endpoint", "beta endpoint", "gamma endpoint"]
    store.upsert_documents(
        [_doc(t, f"d{i}") for i, t in enumerate(texts)], ids=["0", "1", "2"]
    )
    res = store.similarity_search("beta endpoint", k=2)
    assert res[0][0].page_content == "beta endpoint"
    assert res[0][1] <= res[1][1]
    filtered = store.similarity_search("beta endpoint", k=3, filter={"doc_id": "d0"})
    assert [d.page_content for d, _ in filtered] == ["alpha endpoint"]


def test_parallel_writes(store):
    def write(i):
        store.upsert_documents(
            [_doc(f"text {i}-{j}", f"d{i}") for j in range(5)],
            ids=[f"{i}-{j}" for j in range(5)],
        )

    with ThreadPoolExecutor(8) as ex:
        list(ex.map(write, range(8)))
    assert store.count() == 40


def test_survives_reopen(tmp_data_dir, embeddings):
    path = tmp_data_dir / "chroma"
    s1 = ChromaVectorStore(embeddings, persist_dir=path)
    s1.upsert_documents([_doc("persist me")], ids=["p"])
    del s1
    s2 = ChromaVectorStore(embeddings, persist_dir=path)
    assert s2.get(["p"])[0][1].page_content == "persist me"


def test_upsert_with_vectors(store, embeddings):
    texts = ["alpha", "beta"]
    vecs = embeddings.embed_documents(texts)
    store.upsert_with_vectors([_doc(t, "v") for t in texts], ids=["v0", "v1"], vectors=vecs)
    assert store.count() == 2
    assert store.get(["v1"])[0][1].page_content == "beta"
    assert store.similarity_search("beta", k=1)[0][0].page_content == "beta"
    with pytest.raises(ValueError):
        store.upsert_with_vectors([_doc("x")], ids=["a", "b"], vectors=vecs)


def test_ids_of_docs_lists_the_chunks_of_those_documents_in_batches(store):
    store.upsert_documents([_doc(f"t{i}", doc_id=f"d{i % 3}") for i in range(9)], ids=[f"c{i}" for i in range(9)])
    assert sorted(store.ids_of_docs(["d0", "d2"], page=1)) == ["c0", "c2", "c3", "c5", "c6", "c8"]
    assert store.ids_of_docs([]) == [] and store.ids_of_docs(["unknown"]) == []
