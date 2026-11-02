"""Keep only one source (core.ingest.keep_only): no trace of the others in any store, the kept source untouched."""
import hashlib
import json
import sqlite3
from pathlib import Path

import pytest
from langchain_core.documents import Document
from langchain_core.embeddings import DeterministicFakeEmbedding

from core.ingest import keep_only
from core.ingest.loaders._common import make_doc_id
from core.ingest.quarantine import safe_name
from core.storage import ChromaVectorStore, SQLiteKeywordStore, SQLiteRecordStore

EMB = DeterministicFakeEmbedding(size=8)
# name -> (run id, status, chunk texts); the marker word in a text lets the tests look for leftovers in raw bytes
DOCS = {
    "paypal/a.json": ("r1", "indexed", ["keepmark alpha one", "keepmark alpha two", "keepmark alpha three"]),
    "paypal/b.md": ("r1", "indexed", ["keepmark beta one", "keepmark beta two"]),
    "PSD2/c.json": ("r2", "indexed", [f"goneblue c{i}" for i in range(4)]),
    "PSD2/bad.json": ("r2", "failed", []),
    "manifest.json": ("r3", "indexed", ["goneredtop one", "goneredtop two"]),
}
REMOVED_MARKERS = (b"goneblue", b"goneredtop")


def _build(root: Path) -> None:
    db = root / "db"
    records = SQLiteRecordStore(db / "records.sqlite")
    keywords = SQLiteKeywordStore(db / "keywords.sqlite")
    vector = ChromaVectorStore(EMB, persist_dir=db / "chroma")
    for run, name in (("r1", "paypal"), ("r2", "PSD2"), ("r3", "Uploaded files"), ("r4", "again"), ("r5", "crashed")):
        records.insert("ingest_runs", {"run_id": run, "name": name, "started_at": "t", "files": 1, "chunks": 1, "failed": 0, "status": "done"})
    for name, (run, status, texts) in DOCS.items():
        doc_id = make_doc_id(name)
        records.insert("documents", {"doc_id": doc_id, "source": name, "type": "json", "size": 1, "sha256": "x", "status": status,
                                     "chunks": len(texts), "last_run_id": run, "indexed_at": "2026-01-01", "error_code": None})
        if texts:
            ids = [f"{doc_id}:{i}" for i in range(len(texts))]
            metas = [{"doc_id": doc_id, "source": name, "chunk_index": i} for i in range(len(texts))]
            vector.upsert_with_vectors([Document(page_content=t, metadata=m) for t, m in zip(texts, metas)], ids, EMB.embed_documents(texts))
            keywords.upsert(ids, texts, metas)
        records.insert("ingest_stages", {"run_id": run, "file": name, "stage": "chunking", "status": "done", "done": 1, "total": 1})
    for name in ("paypal/a.json", "PSD2/c.json"):  # a run that touched both: it stays, with only the kept file's rows
        records.insert("ingest_stages", {"run_id": "r4", "file": name, "stage": "chunking", "status": "done", "done": 1, "total": 1})
    records.insert("ingest_stages", {"run_id": "r5", "file": "PSD2/c.json", "stage": "chunking", "status": "done", "done": 1, "total": 1})
    records.insert("ingest_errors", {"run_id": "r2", "file": "PSD2/bad.json", "code": "parse_failed", "message": "m", "at": "t"})
    records.insert("ingest_errors", {"run_id": "r5", "file": "", "code": "interrupted", "message": "m", "at": "t"})
    records.insert("ingest_flags", {"run_id": "r1", "file": "paypal/b.md", "chunk_index": 1, "rule": "x", "excerpt": "e", "at": "t"})
    records.insert("ingest_flags", {"run_id": "r2", "file": "PSD2/c.json", "chunk_index": 0, "rule": "x", "excerpt": "e", "at": "t"})
    records.close()
    keywords.close()
    # files on disk, named the way the pipeline names them
    for run, name in (("r1", "paypal/a.json"), ("r1", "paypal/b.md"), ("r2", "PSD2/c.json"), ("r3", "manifest.json")):
        f = root / "raw" / run / safe_name(name)
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(f"original of {name} " + " ".join(t for t in DOCS[name][2]))
    orphan = root / "raw" / "0123456789ab" / "old__leftover.md"  # an original of an earlier removal: no document record
    orphan.parent.mkdir(parents=True)
    orphan.write_text("goneblue orphan")
    (root / "raw" / "sample").mkdir()
    (root / "raw" / "sample" / "input.json").write_text("{}")  # not a run folder
    (root / "raw" / "README.md").write_text("notes")
    for run, name, kind in (("r1", "paypal/b.md", "flagged.json"), ("r2", "PSD2/bad.json", "error.json"), ("r2", "PSD2/c.json", "flagged.json")):
        folder = root / "failed" / run / safe_name(name)
        folder.mkdir(parents=True)
        (folder / kind).write_text(json.dumps({"file": name}))
        (folder / "original.json").write_text("goneblue copy" if name.startswith("PSD2") else "keepmark copy")
    for name in ("paypal/a.json", "PSD2/c.json"):
        f = root / "uploads" / "abcdef012345" / name
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text("staged")
    (root / "db" / "chroma-map.json").write_text(json.dumps({"key": [1, "t"], "ids": ["x"], "points": []}))


@pytest.fixture
def data(tmp_path: Path) -> Path:
    root = tmp_path / "data"
    _build(root)
    return root


def _scalar(path: Path, sql: str):
    conn = sqlite3.connect(path)
    try:
        return conn.execute(sql).fetchall()
    finally:
        conn.close()


def _tree(root: Path, skip: tuple[str, ...] = ("chroma",)) -> dict[str, str]:
    """Every file below `root` (outside the skipped top folders of db/) with a content hash; WAL side files left out."""
    out = {}
    for p in sorted(root.rglob("*")):
        rel = p.relative_to(root)
        if p.is_file() and not p.name.endswith(("-wal", "-shm")) and not (len(rel.parts) > 1 and rel.parts[1] in skip):
            out[rel.as_posix()] = hashlib.sha256(p.read_bytes()).hexdigest()
    return out


def _keep(root: Path, source: str = "paypal", **kw) -> tuple[int, list[str]]:
    lines: list[str] = []
    code = keep_only.run(root, source, out=lines.append, **kw)
    return code, lines


@pytest.fixture(autouse=True)
def _no_backend(monkeypatch):
    monkeypatch.setattr(keep_only, "running_holders", lambda paths: [])


def test_dry_run_reports_and_removes_nothing(data):
    before = _tree(data)
    code, lines = _keep(data, dry_run=True)
    text = "\n".join(lines)
    assert code == 0 and "DRY RUN" in text and "left alone on purpose" in text
    assert _tree(data) == before
    assert _scalar(data / "db" / "records.sqlite", "SELECT COUNT(*) FROM documents") == [(5,)]
    store = ChromaVectorStore(EMB, persist_dir=data / "db" / "chroma")
    assert store.count() == 11


def test_real_run_leaves_no_trace_of_other_sources(data):
    code, lines = _keep(data)
    assert code == 0, "\n".join(lines)
    rec, kw = data / "db" / "records.sqlite", data / "db" / "keywords.sqlite"
    kept_ids = {make_doc_id("paypal/a.json"), make_doc_id("paypal/b.md")}
    # records
    assert {r[0] for r in _scalar(rec, "SELECT source FROM documents")} == {"paypal/a.json", "paypal/b.md"}
    for table in ("ingest_stages", "ingest_errors", "ingest_flags"):
        assert all(f.startswith("paypal/") for (f,) in _scalar(rec, f"SELECT file FROM {table}")), table
    assert _scalar(rec, "SELECT COUNT(*) FROM ingest_stages") == [(3,)]  # r1 x2, r4 x1
    assert {r[0] for r in _scalar(rec, "SELECT run_id FROM ingest_runs")} == {"r1", "r4"}  # r2, r3, r5 only had removed files
    assert _scalar(rec, "SELECT COUNT(*) FROM ingest_errors") == [(0,)]  # also the file-less "interrupted" row of run r5
    assert _scalar(rec, "SELECT COUNT(*) FROM ingest_flags") == [(1,)]
    # vector store and keyword index
    store = ChromaVectorStore(EMB, persist_dir=data / "db" / "chroma")
    snap = store.snapshot(with_vectors=False)
    assert len(snap["ids"]) == 5 and {m["doc_id"] for m in snap["metadatas"]} == kept_ids
    assert {d for (d,) in _scalar(kw, "SELECT doc_id FROM chunk_rows")} == kept_ids
    assert _scalar(kw, "SELECT COUNT(*) FROM chunk_rows") == _scalar(kw, "SELECT COUNT(*) FROM chunks_fts") == [(5,)]
    hits = SQLiteKeywordStore(kw).search("keepmark goneblue goneredtop", k=50)
    assert hits and all(meta["source"].startswith("paypal/") for _, _, meta, _ in hits)
    found = store.similarity_search("goneblue c1", k=20)
    assert found and all(d.metadata["source"].startswith("paypal/") for d, _ in found)
    # files
    assert sorted(p.name for p in (data / "raw" / "r1").iterdir()) == sorted(safe_name(n) for n in ("paypal/a.json", "paypal/b.md"))
    assert sorted(p.name for p in (data / "raw").iterdir()) == ["README.md", "r1", "sample"]  # emptied run folders are gone, others stay
    assert [p.name for p in (data / "failed").rglob("flagged.json")] == ["flagged.json"]
    assert sorted(p.name for p in (data / "failed" / "r1").iterdir()) == [safe_name("paypal/b.md")]
    assert [p.relative_to(data / "uploads").as_posix() for p in (data / "uploads").rglob("*") if p.is_file()] == ["abcdef012345/paypal/a.json"]
    assert not (data / "db" / "chroma-map.json").exists()
    # no byte of a removed text is left in any database or file
    for p in data.rglob("*"):
        if p.is_file():
            blob = p.read_bytes()
            assert not any(m in blob for m in REMOVED_MARKERS), p


def test_kept_source_is_unchanged(data):
    snap = ChromaVectorStore(EMB, persist_dir=data / "db" / "chroma").snapshot()
    prefix = make_doc_id("paypal/a.json")
    want = {i: (t, m, list(map(float, v))) for i, t, m, v in zip(snap["ids"], snap["documents"], snap["metadatas"], snap["embeddings"])
            if i.startswith(prefix)}
    kw_before = SQLiteKeywordStore(data / "db" / "keywords.sqlite").get_many(list(want))
    assert _keep(data)[0] == 0
    after = ChromaVectorStore(EMB, persist_dir=data / "db" / "chroma")
    got = after.chunks_by_ids(list(want))
    assert sorted(got["ids"]) == sorted(want)
    for i, text, meta, vec in zip(got["ids"], got["documents"], got["metadatas"], got["embeddings"]):
        assert (text, meta) == want[i][:2] and list(map(float, vec)) == pytest.approx(want[i][2])
    assert SQLiteKeywordStore(data / "db" / "keywords.sqlite").get_many(list(want)) == kw_before
    rec = SQLiteRecordStore(data / "db" / "records.sqlite")
    assert rec.get("documents", make_doc_id("paypal/a.json"))["chunks"] == 3


def test_second_run_is_a_no_op(data):
    assert _keep(data)[0] == 0
    before = _tree(data)
    code, lines = _keep(data)
    assert code == 0 and any("nothing to remove" in line for line in lines)
    assert _tree(data) == before
    assert ChromaVectorStore(EMB, persist_dir=data / "db" / "chroma").count() == 5


def test_refuses_a_source_with_no_documents(data):
    before = _tree(data)
    for name in ("nosuch", "PayPal"):
        code, lines = _keep(data, name)
        assert code == 2 and "no documents" in lines[0]
    assert "Did you mean 'paypal'" in lines[0]
    assert _tree(data) == before


def test_refuses_while_the_backend_has_the_databases_open(data, monkeypatch):
    monkeypatch.setattr(keep_only, "running_holders", lambda paths: ["4242"])
    before = _tree(data)
    code, lines = _keep(data)
    assert code == 2 and "Stop the backend" in lines[0] and _tree(data) == before
    code, lines = _keep(data, dry_run=True)  # a dry run only reads: it warns and goes on
    assert code == 0 and any(line.startswith("warning:") for line in lines)


def test_refuses_without_lsof_unless_told(data, monkeypatch):
    monkeypatch.setattr(keep_only, "running_holders", lambda paths: None)
    assert _keep(data)[0] == 2
    assert _keep(data, assume_stopped=True)[0] == 0


def test_keeping_the_other_source_works_the_same_way(data):
    assert _keep(data, "PSD2")[0] == 0
    store = ChromaVectorStore(EMB, persist_dir=data / "db" / "chroma")
    assert store.count() == 4
    assert {r[0] for r in _scalar(data / "db" / "records.sqlite", "SELECT source FROM documents")} == {"PSD2/c.json", "PSD2/bad.json"}


def test_an_interrupted_rebuild_is_rolled_back_first(data):
    chroma = data / "db" / "chroma"
    chroma.rename(data / "db" / "chroma.old")  # the swap stopped between its two renames
    (data / "db" / "chroma.new").mkdir()
    ChromaVectorStore(EMB, persist_dir=data / "db" / "chroma.old").count()
    assert keep_only.recover_swap(keep_only.Paths(data)) is not None
    assert chroma.is_dir() and not (data / "db" / "chroma.old").exists() and not (data / "db" / "chroma.new").exists()
    assert _keep(data)[0] == 0


def test_a_stale_saved_map_is_removed_even_when_nothing_else_is(data):
    assert _keep(data)[0] == 0
    (data / "db" / "chroma-map.json").write_text(json.dumps({"key": [5, "t"], "ids": ["gone:0"], "points": []}))
    assert _keep(data)[0] == 0 and not (data / "db" / "chroma-map.json").exists()
