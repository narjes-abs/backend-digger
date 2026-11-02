"""Restore whole sources from another data folder (core.ingest.restore_source): stored vectors copied, nothing embedded."""
import hashlib
import json
import sqlite3
from pathlib import Path

import numpy as np
import pytest
from langchain_core.documents import Document

from core.ingest import keep_only, restore_source
from core.ingest.loaders._common import make_doc_id
from core.ingest.quarantine import safe_name
from core.storage import ChromaVectorStore, SQLiteKeywordStore, SQLiteRecordStore

DIM = 8
RNG = np.random.default_rng(7)
# name -> (run id, chunk texts)
RUN_NAMES = {"r1": "paypal", "r2": "PSD2", "r3": "revolut"}
SOURCE_DOCS = {
    "PSD2/c.json": ("r2", [f"restoreblue c{i}" for i in range(4)]),
    "PSD2/d.json": ("r2", ["restoreblue d0", "restoreblue d1"]),
    "revolut/e.json": ("r3", [f"restoregreen e{i}" for i in range(3)]),
    "paypal/a.json": ("r1", ["paypal alpha", "paypal beta"]),
}


def _store(root: Path, docs: dict, vectors: dict[str, list[float]]):
    db = root / "db"
    records, keywords = SQLiteRecordStore(db / "records.sqlite"), SQLiteKeywordStore(db / "keywords.sqlite")
    vector = ChromaVectorStore(keep_only._NoEmbeddings(), persist_dir=db / "chroma")
    for run, name in sorted({(v[0], RUN_NAMES[v[0]]) for v in docs.values()}):
        records.insert("ingest_runs", {"run_id": run, "name": name, "started_at": "t" + run, "files": 1, "chunks": 1, "failed": 0, "status": "done"})
    for name, (run, texts) in docs.items():
        doc_id = make_doc_id(name)
        records.insert("documents", {"doc_id": doc_id, "source": name, "type": "json", "size": 1, "sha256": "x", "status": "indexed",
                                     "chunks": len(texts), "last_run_id": run, "indexed_at": "2026-01-01", "error_code": None})
        ids = [f"{doc_id}:{i}" for i in range(len(texts))]
        metas = [{"doc_id": doc_id, "source": name, "chunk_index": i, "indexed_at": "2026-01-01"} for i in range(len(texts))]
        vecs = [vectors.setdefault(i, RNG.random(DIM).astype(np.float32).tolist()) for i in ids]
        vector.upsert_with_vectors([Document(page_content=t, metadata=m) for t, m in zip(texts, metas)], ids, vecs)
        keywords.upsert(ids, texts, metas)
        records.insert("ingest_stages", {"run_id": run, "file": name, "stage": "chunking", "status": "done", "done": len(texts), "total": len(texts)})
        f = root / "raw" / run / safe_name(name)
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(f"original of {name}")
    records.close()
    keywords.close()
    keep_only._stop_chroma(vector)


@pytest.fixture
def folders(tmp_path: Path) -> tuple[Path, Path, dict[str, list[float]]]:
    vectors: dict[str, list[float]] = {}
    src, dst = tmp_path / "seed", tmp_path / "data"
    _store(src, SOURCE_DOCS, vectors)
    _store(dst, {"paypal/a.json": SOURCE_DOCS["paypal/a.json"]}, {})  # its own vectors: they must stay as they are
    rec = SQLiteRecordStore(src / "db" / "records.sqlite")  # a flag, an error and a quarantine folder of a PSD2 file
    rec.insert("ingest_flags", {"run_id": "r2", "file": "PSD2/c.json", "chunk_index": 0, "rule": "x", "excerpt": "e", "at": "t"})
    rec.insert("ingest_errors", {"run_id": "r2", "file": "", "code": "interrupted", "message": "m", "at": "t"})
    rec.close()
    folder = src / "failed" / "r2" / safe_name("PSD2/c.json")
    folder.mkdir(parents=True)
    (folder / "flagged.json").write_text(json.dumps({"file": "PSD2/c.json"}))
    (dst / "db" / "chroma-map.json").write_text("{}")
    return src, dst, vectors


@pytest.fixture(autouse=True)
def _no_backend(monkeypatch):
    monkeypatch.setattr(keep_only, "running_holders", lambda paths: [])


def _restore(src: Path, dst: Path, *sources: str, **kw) -> tuple[int, list[str]]:
    lines: list[str] = []
    return restore_source.run(src, dst, list(sources), out=lines.append, **kw), lines


def _tree(root: Path) -> dict[str, str]:
    """Every file below `root` outside the vector folder, with a content hash; WAL side files left out."""
    return {p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(root.rglob("*"))
            if p.is_file() and not p.name.endswith(("-wal", "-shm")) and p.relative_to(root).parts[:2] != ("db", "chroma")}


def _rows(root: Path, sql: str) -> list[tuple]:
    conn = sqlite3.connect(root / "db" / "records.sqlite")
    try:
        return conn.execute(sql).fetchall()
    finally:
        conn.close()


def _vectors(root: Path) -> dict[str, bytes]:
    store = ChromaVectorStore(keep_only._NoEmbeddings(), persist_dir=root / "db" / "chroma")
    snap = store.snapshot()
    return {i: np.asarray(v, dtype=np.float32).tobytes() for i, v in zip(snap["ids"], snap["embeddings"])}


def test_restores_documents_vectors_keywords_runs_and_files(folders):
    src, dst, vectors = folders
    paypal_before = _vectors(dst)
    code, lines = _restore(src, dst, "PSD2", "revolut")
    assert code == 0, "\n".join(lines)
    got = _vectors(dst)
    restored = {i: v for i, v in got.items() if not i.startswith(make_doc_id("paypal/a.json"))}
    assert len(restored) == 9 and set(restored) == {i for i in vectors if not i.startswith(make_doc_id("paypal/a.json"))}
    assert all(v == np.asarray(vectors[i], dtype=np.float32).tobytes() for i, v in restored.items())  # byte-identical, never recomputed
    assert {i: got[i] for i in paypal_before} == paypal_before  # the source already there is untouched
    store = ChromaVectorStore(keep_only._NoEmbeddings(), persist_dir=dst / "db" / "chroma")
    one = store.chunks_by_ids([f"{make_doc_id('PSD2/c.json')}:2"])
    assert one["documents"] == ["restoreblue c2"] and one["metadatas"][0]["source"] == "PSD2/c.json"
    # records
    assert {r[0] for r in _rows(dst, "SELECT source FROM documents")} == set(SOURCE_DOCS)
    assert {r[0] for r in _rows(dst, "SELECT run_id FROM ingest_runs")} == {"r1", "r2", "r3"}
    assert _rows(dst, "SELECT name FROM ingest_runs WHERE run_id='r2'") == [("PSD2",)]
    assert _rows(dst, "SELECT COUNT(*) FROM ingest_stages") == [(4,)]
    assert _rows(dst, "SELECT COUNT(*) FROM ingest_flags") == [(1,)]
    assert _rows(dst, "SELECT COUNT(*) FROM ingest_errors") == [(1,)]  # the file-less row of the new run follows it
    # keywords: same ids, texts and metadata as in the source folder
    ids = list(restored)
    want = SQLiteKeywordStore(src / "db" / "keywords.sqlite").get_many(ids)
    assert SQLiteKeywordStore(dst / "db" / "keywords.sqlite").get_many(ids) == want and len(want) == 9
    assert SQLiteKeywordStore(dst / "db" / "keywords.sqlite").search("restoregreen", k=5)
    # files
    assert (dst / "raw" / "r2" / safe_name("PSD2/c.json")).read_text() == "original of PSD2/c.json"
    assert (dst / "raw" / "r3" / safe_name("revolut/e.json")).is_file()
    assert (dst / "failed" / "r2" / safe_name("PSD2/c.json") / "flagged.json").is_file()
    assert not (dst / "db" / "chroma-map.json").exists()


def test_second_run_is_a_no_op(folders):
    src, dst, _ = folders
    assert _restore(src, dst, "PSD2")[0] == 0
    before = _tree(dst)
    vectors = _vectors(dst)
    code, lines = _restore(src, dst, "PSD2")
    assert code == 0 and any("nothing to restore" in line for line in lines)
    assert _tree(dst) == before and _vectors(dst) == vectors
    assert _rows(dst, "SELECT COUNT(*) FROM ingest_stages") == [(3,)]


def test_refuses_an_existing_source_with_a_different_document_set(folders):
    src, dst, _ = folders
    assert _restore(src, dst, "PSD2")[0] == 0
    conn = sqlite3.connect(dst / "db" / "records.sqlite")
    with conn:
        conn.execute("DELETE FROM documents WHERE source = 'PSD2/d.json'")
    conn.close()
    before = _tree(dst)
    code, lines = _restore(src, dst, "revolut", "PSD2")  # nothing is written, not even for the source that would be fine
    assert code == 2 and "different document set" in lines[0]
    assert _tree(dst) == before
    assert not _rows(dst, "SELECT 1 FROM documents WHERE source LIKE 'revolut/%'")


def test_refuses_a_source_missing_in_the_from_folder(folders):
    src, dst, _ = folders
    before = _tree(dst)
    code, lines = _restore(src, dst, "psd2")
    assert code == 2 and "no documents" in lines[0] and "Did you mean 'PSD2'" in lines[0]
    assert _tree(dst) == before


def test_dry_run_writes_nothing(folders):
    src, dst, _ = folders
    before, src_before, vectors = _tree(dst), _tree(src), _vectors(dst)
    code, lines = _restore(src, dst, "PSD2", "revolut", dry_run=True)
    text = "\n".join(lines)
    assert code == 0 and "DRY RUN" in text and "total: 3 documents, 9 chunks" in text
    assert _tree(dst) == before and _tree(src) == src_before and _vectors(dst) == vectors
    assert (dst / "db" / "chroma-map.json").exists()


def test_refuses_while_the_backend_has_the_databases_open(folders, monkeypatch):
    src, dst, _ = folders
    monkeypatch.setattr(keep_only, "running_holders", lambda paths: ["4242"])
    before = _tree(dst)
    code, lines = _restore(src, dst, "PSD2")
    assert code == 2 and "Stop the backend" in lines[0] and _tree(dst) == before


def test_refuses_the_same_folder_twice(folders):
    src, _, _ = folders
    assert _restore(src, src, "PSD2")[0] == 2
