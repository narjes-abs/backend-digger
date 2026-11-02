from concurrent.futures import ThreadPoolExecutor

import pytest

from core.storage import SQLiteRecordStore


@pytest.fixture
def store(tmp_data_dir):
    s = SQLiteRecordStore(tmp_data_dir / "records.sqlite")
    yield s
    s.close()


def test_crud_round_trip(store):
    store.insert(
        "documents", {"doc_id": "d1", "source": "a.md", "type": "md", "status": "new"}
    )
    assert store.get("documents", "d1")["source"] == "a.md"
    store.update("documents", "d1", {"status": "indexed", "chunks": 4})
    row = store.get("documents", "d1")
    assert row["status"] == "indexed" and row["chunks"] == 4
    store.upsert("documents", {"doc_id": "d1", "source": "b.md", "type": "md"})
    assert store.get("documents", "d1")["source"] == "b.md"
    assert store.delete("documents", "d1") is True
    assert store.get("documents", "d1") is None


def test_query_and_batch(store):
    store.batch_upsert(
        "documents",
        [
            {
                "doc_id": f"d{i}",
                "source": f"{i}.md",
                "type": "md",
                "size": i,
                "status": "ok" if i % 2 else "bad",
            }
            for i in range(6)
        ],
    )
    rows = store.query("documents", {"status": "ok"}, order_by="size DESC", limit=2)
    assert [r["doc_id"] for r in rows] == ["d5", "d3"]
    assert len(store.query("documents")) == 6


def test_composite_key_tables(store):
    store.upsert(
        "ingest_stages",
        {
            "run_id": "r",
            "file": "a",
            "stage": "load",
            "status": "running",
            "done": 1,
            "total": 3,
        },
    )
    store.upsert(
        "ingest_stages",
        {
            "run_id": "r",
            "file": "a",
            "stage": "load",
            "status": "done",
            "done": 3,
            "total": 3,
        },
    )
    rows = store.query("ingest_stages", {"run_id": "r"})
    assert len(rows) == 1 and rows[0]["status"] == "done"
    store.insert(
        "ingest_errors",
        {"run_id": "r", "file": "a", "code": "empty_file", "message": "m"},
    )
    assert store.query("ingest_errors", {"code": "empty_file"})[0]["file"] == "a"


def test_rejects_unknown_table_or_column(store):
    with pytest.raises(ValueError):
        store.get("nope", "x")
    with pytest.raises(ValueError):
        store.insert("documents", {"doc_id": "x", "bad_col": 1})
    with pytest.raises(ValueError):
        store.query(
            "documents", {"status": "ok"}, order_by="size; DROP TABLE documents"
        )


def test_parallel_writes(store):
    def write(i):
        for j in range(25):
            store.upsert(
                "documents", {"doc_id": f"{i}-{j}", "source": "s", "type": "md"}
            )

    with ThreadPoolExecutor(8) as ex:
        list(ex.map(write, range(8)))
    assert len(store.query("documents")) == 200


def test_survives_reopen(tmp_data_dir):
    p = tmp_data_dir / "records.sqlite"
    s1 = SQLiteRecordStore(p)
    s1.insert("ingest_runs", {"run_id": "r1", "name": "n", "status": "done"})
    s1.close()
    s2 = SQLiteRecordStore(p)
    assert s2.get("ingest_runs", "r1")["name"] == "n"
    assert s2.schema_version() == 3
    s2.close()


def test_new_tables_and_columns(store):
    store.insert("ingest_errors", {"run_id": "r", "file": "a.json", "code": "parse_failed", "message": "m",
                                   "at": "t", "failed_dir": "failed/r/a.json", "stage": "loading"})
    assert store.errors_for_run("r")[0]["failed_dir"] == "failed/r/a.json"
    assert store.errors_for_run("r")[0]["stage"] == "loading"
    store.insert("ingest_flags", {"run_id": "r", "file": "a.md", "chunk_index": 2, "location": "document",
                                  "rule": "hidden_unicode", "excerpt": "x", "at": "t"})
    assert store.query("ingest_flags", {"run_id": "r"})[0]["rule"] == "hidden_unicode"


def test_migrates_version_2_database(tmp_data_dir):
    import sqlite3

    p = tmp_data_dir / "v2.sqlite"
    conn = sqlite3.connect(p)
    conn.executescript(
        """
        CREATE TABLE ingest_errors (run_id TEXT, file TEXT, code TEXT, message TEXT, at TEXT, failed_dir TEXT);
        CREATE TABLE schema_version (version INTEGER NOT NULL);
        INSERT INTO schema_version VALUES (2);
        INSERT INTO ingest_errors VALUES ('r0', 'old.json', 'parse_failed', 'm', 't', NULL);
        """
    )
    conn.commit()
    conn.close()
    s = SQLiteRecordStore(p)
    assert s.schema_version() == 3
    assert s.errors_for_run("r0")[0]["stage"] is None
    s.close()


def test_migrates_version_1_database(tmp_data_dir):
    import sqlite3

    p = tmp_data_dir / "old.sqlite"
    conn = sqlite3.connect(p)
    conn.executescript(
        """
        CREATE TABLE ingest_errors (run_id TEXT, file TEXT, code TEXT, message TEXT, at TEXT);
        CREATE TABLE schema_version (version INTEGER NOT NULL);
        INSERT INTO schema_version VALUES (1);
        INSERT INTO ingest_errors VALUES ('r0', 'old.json', 'parse_failed', 'old error', 't');
        """
    )
    conn.commit()
    conn.close()
    s = SQLiteRecordStore(p)
    assert s.schema_version() == 3
    old = s.errors_for_run("r0")[0]
    assert old["message"] == "old error" and old["failed_dir"] is None and old["stage"] is None
    s.insert("ingest_flags", {"run_id": "r0", "file": "f", "rule": "long_base64"})
    s.close()
    s2 = SQLiteRecordStore(p)  # reopening a migrated database is a no-op
    assert s2.schema_version() == 3 and len(s2.query("ingest_errors")) == 1
    s2.close()


class _FailingConn:
    """A connection that raises on the first statement matching `needle` and passes everything else through."""

    def __init__(self, conn, needle):
        self._conn, self._needle = conn, needle

    def execute(self, sql, *args):
        if self._needle in sql:
            raise RuntimeError("stopped here")
        return self._conn.execute(sql, *args)

    def __getattr__(self, name):
        return getattr(self._conn, name)


def _seed_run(store):
    store.insert("ingest_runs", {"run_id": "r1", "name": "n", "files": 5, "chunks": 10, "failed": 1, "status": "done"})
    for f in ("a/x.md", "b/y.md"):
        store.upsert("ingest_stages", {"run_id": "r1", "file": f, "stage": "saving", "status": "done"})
        store.insert("ingest_errors", {"run_id": "r1", "file": f, "code": "c"})
        store.insert("ingest_flags", {"run_id": "r1", "file": f, "chunk_index": 0})
        store.insert("documents", {"doc_id": f, "source": f, "last_run_id": "r1"})


def _state(store):
    return [store.query(t) for t in ("ingest_runs", "ingest_stages", "ingest_errors", "ingest_flags", "documents")]


def test_remove_run_share_shrinks_the_run_and_takes_only_the_given_files(store):
    _seed_run(store)
    store.remove_run_share("r1", ["a/x.md"], 1, 4, 1)
    assert {k: v for k, v in store.get("ingest_runs", "r1").items() if k in ("files", "chunks", "failed")} == {"files": 4, "chunks": 6, "failed": 0}
    for table in ("ingest_stages", "ingest_errors", "ingest_flags"):
        assert [r["file"] for r in store.query(table)] == ["b/y.md"]
    assert {d["doc_id"]: d["last_run_id"] for d in store.query("documents")} == {"a/x.md": None, "b/y.md": "r1"}


def test_remove_run_share_never_goes_below_zero_and_can_drop_the_run(store):
    _seed_run(store)
    store.remove_run_share("r1", [], 99, 99, 99)
    assert {k: v for k, v in store.get("ingest_runs", "r1").items() if k in ("files", "chunks", "failed")} == {"files": 0, "chunks": 0, "failed": 0}
    store.remove_run_share("r1", ["a/x.md", "b/y.md"], drop_run=True)
    assert store.get("ingest_runs", "r1") is None and not store.query("ingest_stages")


@pytest.mark.parametrize("needle", ["DELETE FROM ingest_errors", "UPDATE documents", "UPDATE ingest_runs"])
def test_remove_run_share_stopped_inside_changes_nothing(store, needle):
    _seed_run(store)
    before = _state(store)
    real = store._conn()
    store._local.conn = _FailingConn(real, needle)
    with pytest.raises(RuntimeError):
        store.remove_run_share("r1", ["a/x.md"], 1, 4, 1)
    store._local.conn = real
    assert _state(store) == before


def test_remove_run_share_refuses_negative_amounts(store):
    with pytest.raises(ValueError):
        store.remove_run_share("r1", [], -1)
