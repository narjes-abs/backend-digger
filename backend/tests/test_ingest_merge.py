import numpy as np
import pytest

from core.ingest.loaders._common import make_doc_id
from core.ingest.merge import MergeError, merge_documents, plan_merge
from core.storage import SQLiteKeywordStore, SQLiteRecordStore
from tests.test_ingest_live import MD, TXT, client, events_of, upload  # noqa: F401


class FakeVector:
    """Dict-backed stand-in for ChromaVectorStore: id -> (text, metadata, vector)."""

    def __init__(self):
        self.rows = {}

    def add(self, doc_id, index, text, vec):
        self.rows[f"{doc_id}:{index}"] = (text, {"doc_id": doc_id, "source": doc_id, "chunk_index": index}, vec)

    def chunks_of(self, doc_id):
        rows = sorted(((i, r) for i, r in self.rows.items() if r[1]["doc_id"] == doc_id), key=lambda t: t[1][1]["chunk_index"])
        return {"ids": [i for i, _ in rows], "documents": [r[0] for _, r in rows], "metadatas": [r[1] for _, r in rows],
                "embeddings": [r[2] for _, r in rows]}

    def chunks_by_ids(self, ids):
        rows = [(i, self.rows[i]) for i in ids if i in self.rows]
        return {"ids": [i for i, _ in rows], "documents": [r[0] for _, r in rows], "metadatas": [r[1] for _, r in rows],
                "embeddings": [r[2] for _, r in rows]}

    def delete(self, ids):
        for i in ids:
            self.rows.pop(i, None)

    def upsert_with_vectors(self, docs, ids, vectors):
        for d, i, v in zip(docs, ids, vectors):
            self.rows[i] = (d.page_content, dict(d.metadata), v)

    def delete_where(self, where):
        self.rows = {i: r for i, r in self.rows.items() if r[1]["doc_id"] != where["doc_id"]}


@pytest.fixture
def stores(tmp_path):
    records, keyword, vector = SQLiteRecordStore(tmp_path / "r.db"), SQLiteKeywordStore(tmp_path / "k.db"), FakeVector()

    def doc(doc_id, name, chunks):  # chunks: list of (text, vector)
        records.upsert("documents", {"doc_id": doc_id, "source": name, "status": "indexed", "chunks": len(chunks)})
        for n, (text, vec) in enumerate(chunks):
            vector.add(doc_id, n, text, vec)
            keyword.upsert([f"{doc_id}:{n}"], [text], [vector.rows[f"{doc_id}:{n}"][1]])

    yield records, keyword, vector, doc
    records.close()
    keyword.close()


E = [[1.0, 0, 0], [0, 1.0, 0], [0, 0, 1.0]]


def test_plan_splits_duplicates_from_unique(stores):
    records, keyword, vector, doc = stores
    doc("K", "k.md", [("a", E[0]), ("b", E[1])])
    doc("D", "d.md", [("a2", [0.99, 0.01, 0]), ("c", E[2])])
    plan, _, _ = plan_merge("K", "D", records, vector)
    assert (plan.moved, plan.dropped) == ([1], [0])
    assert plan.counts() == {"chunks_moved": 1, "chunks_dropped": 1, "document_removed": True,
                             "keep": {"id": "K", "name": "k.md", "chunks_before": 2, "chunks_after": 3},
                             "drop": {"id": "D", "name": "d.md", "chunks": 2}}
    assert len(vector.rows) == 4  # a plan writes nothing


def test_merge_moves_unique_chunks_and_removes_drop(stores):
    records, keyword, vector, doc = stores
    doc("K", "k.md", [("a", E[0]), ("b", E[1])])
    doc("D", "d.md", [("a2", E[0]), ("c", E[2])])
    plan, k, d = plan_merge("K", "D", records, vector)
    merge_documents(plan, k, d, records, vector, keyword)
    assert sorted(vector.rows) == ["K:0", "K:1", "K:2"]
    text, meta, vec = vector.rows["K:2"]
    assert (text, vec) == ("c", E[2])
    assert meta == {"doc_id": "K", "source": "k.md", "chunk_index": 2}
    assert records.get("documents", "D") is None and records.get("documents", "K")["chunks"] == 3
    assert keyword.count() == 3
    assert [r[0] for r in keyword.search("c", k=5)] == ["K:2"]


def test_merge_is_repeatable_after_a_crash_before_the_drop(stores):
    records, keyword, vector, doc = stores
    doc("K", "k.md", [("a", E[0])])
    doc("D", "d.md", [("a", E[0]), ("c", E[2])])
    plan, k, d = plan_merge("K", "D", records, vector)

    real_delete = vector.delete_where
    vector.delete_where = lambda where: (_ for _ in ()).throw(RuntimeError("disk"))
    with pytest.raises(RuntimeError):
        merge_documents(plan, k, d, records, vector, keyword)
    vector.delete_where = real_delete
    assert records.get("documents", "D") is not None  # D is still listed (marked failed, retryable)
    assert {"K:0", "K:1", "D:0", "D:1"} == set(vector.rows)
    plan2, k2, d2 = plan_merge("K", "D", records, vector)
    assert plan2.moved == [] and len(plan2.dropped) == 2  # the copy in K now counts as a duplicate
    merge_documents(plan2, k2, d2, records, vector, keyword)
    assert sorted(vector.rows) == ["K:0", "K:1"] and records.get("documents", "D") is None
    assert records.get("documents", "K")["chunks"] == 2


def test_plan_rejects_same_and_unknown(stores):
    records, keyword, vector, doc = stores
    doc("K", "k.md", [("a", E[0])])
    with pytest.raises(MergeError) as e:
        plan_merge("K", "K", records, vector)
    assert e.value.code == "same_document"
    with pytest.raises(MergeError) as e:
        plan_merge("K", "nope", records, vector)
    assert e.value.code == "not_found"


def _ids(client):
    return {d["name"]: d for d in client.get("/ingest/documents").json()}


def test_merge_endpoint_preview_confirm_and_guards(client):
    run_id = upload(client, [("orders.md", MD), ("orders_copy.md", MD), ("pay.txt", TXT)])
    events_of(client, run_id)
    docs = _ids(client)
    keep, dup, other = (docs[n]["id"] for n in ("orders.md", "orders_copy.md", "pay.txt"))
    chunks_before = client.app.state.stores.vector.count()
    body = {"keep_id": keep, "drop_id": dup}

    pre = client.post("/ingest/documents/merge", json=body)
    assert pre.status_code == 200 and pre.json()["dry_run"] is True
    assert pre.json()["chunks_moved"] == 0 and pre.json()["chunks_dropped"] == docs["orders_copy.md"]["chunks"]
    assert client.app.state.stores.vector.count() == chunks_before  # preview writes nothing

    assert client.post("/ingest/documents/merge", json={**body, "dry_run": False}).status_code == 422  # needs the preview counts
    stale = {"chunks_moved": 1, "chunks_dropped": 0}
    assert client.post("/ingest/documents/merge", json={**body, "dry_run": False, "expected": stale}).status_code == 409
    assert client.post("/ingest/documents/merge", json={"keep_id": keep, "drop_id": keep}).status_code == 422
    assert client.post("/ingest/documents/merge", json={"keep_id": keep, "drop_id": "nope"}).status_code == 404
    assert client.post("/ingest/documents/merge", json={"keep_id": "..%2Fx", "drop_id": keep}).status_code == 404

    expected = {k: pre.json()[k] for k in ("chunks_moved", "chunks_dropped")}
    done = client.post("/ingest/documents/merge", json={**body, "dry_run": False, "expected": expected})
    assert done.status_code == 200 and done.json()["dry_run"] is False
    assert set(_ids(client)) == {"orders.md", "pay.txt"}
    assert client.app.state.stores.vector.count() == chunks_before - docs["orders_copy.md"]["chunks"]

    # unique content moves: pay.txt into orders.md
    pre = client.post("/ingest/documents/merge", json={"keep_id": keep, "drop_id": other}).json()
    assert pre["chunks_moved"] == docs["pay.txt"]["chunks"] and pre["chunks_dropped"] == 0
    r = client.post("/ingest/documents/merge", json={"keep_id": keep, "drop_id": other, "dry_run": False,
                                                    "expected": {"chunks_moved": pre["chunks_moved"], "chunks_dropped": 0}})
    assert r.status_code == 200
    assert _ids(client)["orders.md"]["chunks"] == docs["orders.md"]["chunks"] + docs["pay.txt"]["chunks"]
    assert client.app.state.stores.vector.count() == chunks_before - docs["orders_copy.md"]["chunks"]


def test_merge_is_refused_while_a_document_is_being_indexed(client):
    from core.ingest.live import LiveRun, LiveRuns

    events_of(client, upload(client, [("orders.md", MD), ("pay.txt", TXT)]))
    live = LiveRuns()
    live._add(LiveRun("busy-run", ["pay.txt"]))
    client.app.state.live_runs = live
    r = client.post("/ingest/documents/merge", json={"keep_id": make_doc_id("orders.md"), "drop_id": make_doc_id("pay.txt")})
    assert r.status_code == 409 and "pay.txt" in r.json()["detail"]
    assert len(client.get("/ingest/documents").json()) == 2
