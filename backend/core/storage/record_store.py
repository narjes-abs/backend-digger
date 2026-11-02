"""SQLiteRecordStore: documents, ingest runs, stage progress and errors in one SQLite file (stdlib sqlite3).

WAL mode; one connection per thread for reads, all writes serialised by a lock. Table and column names are
checked against the schema, so no caller text reaches SQL unchecked.
"""

import re
import sqlite3
import threading
from collections.abc import Sequence
from pathlib import Path
from typing import Any

SCHEMA_VERSION = 3  # 2: ingest_flags table, ingest_errors.failed_dir; 3: ingest_errors.stage

# table -> (columns, primary key columns)
TABLES: dict[str, tuple[tuple[str, ...], tuple[str, ...]]] = {
    "documents": (
        (
            "doc_id",
            "source",
            "type",
            "size",
            "sha256",
            "status",
            "chunks",
            "last_run_id",
            "indexed_at",
            "error_code",
        ),
        ("doc_id",),
    ),
    "ingest_runs": (
        (
            "run_id",
            "name",
            "started_at",
            "finished_at",
            "files",
            "chunks",
            "failed",
            "status",
        ),
        ("run_id",),
    ),
    "ingest_stages": (
        ("run_id", "file", "stage", "status", "done", "total", "message", "updated_at"),
        ("run_id", "file", "stage"),
    ),
    "ingest_errors": (("run_id", "file", "code", "message", "at", "failed_dir", "stage"), ()),
    "ingest_flags": (("run_id", "file", "chunk_index", "location", "rule", "excerpt", "at"), ()),
}

_DDL = """
CREATE TABLE IF NOT EXISTS documents (
  doc_id TEXT PRIMARY KEY, source TEXT, type TEXT, size INTEGER, sha256 TEXT, status TEXT,
  chunks INTEGER, last_run_id TEXT, indexed_at TEXT, error_code TEXT);
CREATE TABLE IF NOT EXISTS ingest_runs (
  run_id TEXT PRIMARY KEY, name TEXT, started_at TEXT, finished_at TEXT,
  files INTEGER, chunks INTEGER, failed INTEGER, status TEXT);
CREATE TABLE IF NOT EXISTS ingest_stages (
  run_id TEXT, file TEXT, stage TEXT, status TEXT, done INTEGER, total INTEGER, message TEXT, updated_at TEXT,
  PRIMARY KEY (run_id, file, stage));
CREATE TABLE IF NOT EXISTS ingest_errors (
  run_id TEXT, file TEXT, code TEXT, message TEXT, at TEXT, failed_dir TEXT, stage TEXT);
CREATE TABLE IF NOT EXISTS ingest_flags (
  run_id TEXT, file TEXT, chunk_index INTEGER, location TEXT, rule TEXT, excerpt TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);
"""

_ORDER_RE = re.compile(r"^\s*(\w+)(\s+(ASC|DESC))?\s*$", re.IGNORECASE)


class SQLiteRecordStore:
    def __init__(self, path: str | Path | None = None) -> None:
        if path is None:
            from core.config import get_settings

            path = get_settings().db_dir / "records.sqlite"
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._local = threading.local()
        self._conns: list[sqlite3.Connection] = []
        with self._lock:
            conn = self._conn()
            conn.executescript(_DDL)
            current = conn.execute("SELECT MAX(version) FROM schema_version").fetchone()[0]
            if current is not None and current < SCHEMA_VERSION:
                self._migrate(conn)
            if current is None or current < SCHEMA_VERSION:
                conn.execute("INSERT INTO schema_version VALUES (?)", (SCHEMA_VERSION,))
            conn.commit()

    @staticmethod
    def _migrate(conn: sqlite3.Connection) -> None:
        """Bring an older database up to SCHEMA_VERSION (new tables were already created by the DDL)."""
        cols = {r[1] for r in conn.execute("PRAGMA table_info(ingest_errors)")}
        if "failed_dir" not in cols:  # version 1 -> 2
            conn.execute("ALTER TABLE ingest_errors ADD COLUMN failed_dir TEXT")
        if "stage" not in cols:  # version 2 -> 3 (old rows keep NULL)
            conn.execute("ALTER TABLE ingest_errors ADD COLUMN stage TEXT")

    # -- connections -------------------------------------------------------
    def _conn(self) -> sqlite3.Connection:
        conn = getattr(self._local, "conn", None)
        if conn is None:
            conn = sqlite3.connect(self.path, timeout=30)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
            self._local.conn = conn
            self._conns.append(conn)
        return conn

    def close(self) -> None:
        with self._lock:
            for c in self._conns:
                try:
                    c.close()
                except sqlite3.Error:
                    pass
            self._conns.clear()
            self._local = threading.local()

    def schema_version(self) -> int:
        return (
            self._conn()
            .execute("SELECT MAX(version) FROM schema_version")
            .fetchone()[0]
        )

    # -- validation helpers --------------------------------------------------
    @staticmethod
    def _table(table: str) -> tuple[tuple[str, ...], tuple[str, ...]]:
        if table not in TABLES:
            raise ValueError(f"unknown table: {table}")
        return TABLES[table]

    def _check_cols(self, table: str, cols: Sequence[str]) -> None:
        allowed = self._table(table)[0]
        bad = [c for c in cols if c not in allowed]
        if bad:
            raise ValueError(f"unknown column(s) for {table}: {bad}")

    def _key_where(self, table: str, key: Any) -> tuple[str, list[Any]]:
        pk = self._table(table)[1]
        if not pk:
            raise ValueError(f"{table} has no primary key")
        parts = list(key) if isinstance(key, (tuple, list)) else [key]
        if len(parts) != len(pk):
            raise ValueError(f"{table} key needs {len(pk)} part(s): {pk}")
        return " AND ".join(f"{c}=?" for c in pk), parts

    def _write(self, sql: str, params: Sequence[Any] = (), many: bool = False) -> int:
        with self._lock:
            conn = self._conn()
            try:
                cur = (
                    conn.executemany(sql, params) if many else conn.execute(sql, params)
                )
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            return cur.rowcount

    # -- generic CRUD ----------------------------------------------------------
    def insert(self, table: str, data: dict[str, Any]) -> None:
        self._check_cols(table, list(data))
        cols = list(data)
        self._write(
            f"INSERT INTO {table} ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})",
            [data[c] for c in cols],
        )

    def _upsert_sql(self, table: str, cols: list[str]) -> str:
        self._check_cols(table, cols)
        pk = self._table(table)[1]
        if not pk:
            return f"INSERT INTO {table} ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})"
        missing = [c for c in pk if c not in cols]
        if missing:
            raise ValueError(f"missing key column(s) for {table}: {missing}")
        rest = [c for c in cols if c not in pk]
        action = (
            "DO UPDATE SET " + ",".join(f"{c}=excluded.{c}" for c in rest)
            if rest
            else "DO NOTHING"
        )
        return (
            f"INSERT INTO {table} ({','.join(cols)}) VALUES ({','.join('?' * len(cols))}) "
            f"ON CONFLICT ({','.join(pk)}) {action}"
        )

    def upsert(self, table: str, data: dict[str, Any]) -> None:
        cols = list(data)
        self._write(self._upsert_sql(table, cols), [data[c] for c in cols])

    def batch_upsert(self, table: str, items: Sequence[dict[str, Any]]) -> None:
        if not items:
            return
        cols = list(items[0])
        if any(set(i) != set(cols) for i in items):
            raise ValueError("all items in a batch must have the same columns")
        self._write(
            self._upsert_sql(table, cols),
            [[i[c] for c in cols] for i in items],
            many=True,
        )

    def get(self, table: str, key: Any) -> dict[str, Any] | None:
        where, params = self._key_where(table, key)
        row = (
            self._conn()
            .execute(f"SELECT * FROM {table} WHERE {where}", params)
            .fetchone()
        )
        return dict(row) if row else None

    def update(self, table: str, key: Any, changes: dict[str, Any]) -> bool:
        if not changes:
            return False
        self._check_cols(table, list(changes))
        where, kparams = self._key_where(table, key)
        sets = ",".join(f"{c}=?" for c in changes)
        return (
            self._write(
                f"UPDATE {table} SET {sets} WHERE {where}",
                [*changes.values(), *kparams],
            )
            > 0
        )

    def delete(self, table: str, key: Any) -> bool:
        where, params = self._key_where(table, key)
        return self._write(f"DELETE FROM {table} WHERE {where}", params) > 0

    def batch_delete(self, table: str, keys: Sequence[Any]) -> int:
        n = 0
        for k in keys:
            n += self.delete(table, k)
        return n

    def delete_where(self, table: str, where: dict[str, Any]) -> int:
        self._check_cols(table, list(where))
        if not where:
            raise ValueError("delete_where needs a non-empty filter")
        clause = " AND ".join(f"{c}=?" for c in where)
        return self._write(f"DELETE FROM {table} WHERE {clause}", list(where.values()))

    def query(
        self,
        table: str,
        where: dict[str, Any] | None = None,
        order_by: str | None = None,
        limit: int | None = None,
    ) -> list[dict[str, Any]]:
        where = where or {}
        self._check_cols(table, list(where))
        sql = f"SELECT * FROM {table}"
        params: list[Any] = list(where.values())
        if where:
            sql += " WHERE " + " AND ".join(f"{c}=?" for c in where)
        if order_by:
            m = _ORDER_RE.match(order_by)
            if not m:
                raise ValueError(f"bad order_by: {order_by!r}")
            self._check_cols(table, [m.group(1)])
            sql += f" ORDER BY {m.group(1)} {(m.group(3) or 'ASC').upper()}"
        if limit is not None:
            sql += " LIMIT ?"
            params.append(int(limit))
        return [dict(r) for r in self._conn().execute(sql, params).fetchall()]

    def remove_run_share(
        self,
        run_id: str,
        files: Sequence[str],
        files_delta: int = 0,
        chunks_delta: int = 0,
        failed_delta: int = 0,
        drop_run: bool = False,
    ) -> None:
        """Take `files` out of one ingest run in a single transaction: their stage, error and flag rows go, the documents
        of those files stop pointing at the run (`last_run_id` NULL), and the run row either goes (`drop_run`) or loses
        the given amounts from files, chunks and failed (never below 0).

        One lock, one commit, rollback on any error: a stop leaves the run either as it was or fully done. Clearing
        `last_run_id` in the same commit is what makes a second call, planned from the state left behind, find nothing
        to take off again."""
        if min(files_delta, chunks_delta, failed_delta) < 0:
            raise ValueError("deltas must not be negative")
        for table in ("ingest_stages", "ingest_errors", "ingest_flags", "documents", "ingest_runs"):
            self._table(table)
        with self._lock:
            conn = self._conn()
            try:
                for start in range(0, len(files), 500):
                    part = list(files[start : start + 500])
                    marks = ",".join("?" * len(part))
                    for table in ("ingest_stages", "ingest_errors", "ingest_flags"):
                        conn.execute(f"DELETE FROM {table} WHERE run_id=? AND file IN ({marks})", [run_id, *part])
                    conn.execute(f"UPDATE documents SET last_run_id=NULL WHERE last_run_id=? AND source IN ({marks})", [run_id, *part])
                if drop_run:
                    conn.execute("DELETE FROM ingest_runs WHERE run_id=?", [run_id])
                elif files_delta or chunks_delta or failed_delta:
                    conn.execute(
                        "UPDATE ingest_runs SET files=MAX(COALESCE(files,0)-?,0), chunks=MAX(COALESCE(chunks,0)-?,0), "
                        "failed=MAX(COALESCE(failed,0)-?,0) WHERE run_id=?",
                        [files_delta, chunks_delta, failed_delta, run_id],
                    )
                conn.commit()
            except Exception:
                conn.rollback()
                raise

    # -- small typed helpers -----------------------------------------------------
    def documents_by_status(self, status: str) -> list[dict[str, Any]]:
        return self.query("documents", {"status": status}, order_by="doc_id")

    def errors_for_run(self, run_id: str) -> list[dict[str, Any]]:
        return self.query("ingest_errors", {"run_id": run_id})
