"""SQLiteKeywordStore: exact-word search over chunks with SQLite FTS5 and BM25 ranking (stdlib sqlite3).

Why it exists: embeddings are weak on exact identifiers (`E-4012`, `/v2/payments/{paymentId}/refunds`). This store
finds them by words, next to the vector store.

Tokenizer choice (checked against the FTS5 docs, sqlite.org/fts5.html):
- `unicode61 remove_diacritics 2` (the default tokenizer family): case-insensitive, splits on punctuation, so
  `E-4012` -> `e 4012`, `/v2/payments/{paymentId}/refunds` -> `v2 payments paymentid refunds`. A query is cut by the
  same tokenizer, and each query piece is sent as a quoted phrase, so the identifier matches as an exact word
  sequence. `porter` stemming is NOT used: it would blur identifiers and error codes.
- Extra column `identifiers`, filled at upsert from the text: every path-like (`/v2/x/{id}`), code-like (`E-4012`)
  and compound (camelCase, snake_case, kebab-case) token, plus its parts (`paymentId` -> `payment id`), plus
  metadata `api_key`/`path`. `bm25()` weights it 3x the text column, so a chunk that is ABOUT an identifier beats one
  that only mentions it, and "payment id" finds `paymentId`.

User text never reaches FTS5 syntax: it is split on whitespace and every piece becomes a quoted phrase (inner quotes
doubled); pieces without a letter or digit are dropped; pieces and the whole query are OR-ed, so BM25 ranks chunks
that match more and rarer pieces first. `search` returns `(id, text, metadata, score)` with higher = better
(score = -bm25(); FTS5's bm25 is lower-is-better). Metadata is stored as JSON; `filter` matches scalar keys exactly.
All writes are serialised with a lock; reads use one connection per thread (WAL mode).
"""

import json
import re
import sqlite3
import threading
from collections.abc import Sequence
from pathlib import Path
from typing import Any

_DDL = """
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  text, identifiers, id UNINDEXED, metadata UNINDEXED,
  tokenize = 'unicode61 remove_diacritics 2');
CREATE TABLE IF NOT EXISTS chunk_rows (id TEXT PRIMARY KEY, doc_id TEXT, fts_rowid INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS chunk_rows_doc ON chunk_rows (doc_id);
"""

_TEXT_WEIGHT, _IDENT_WEIGHT = 1.0, 3.0
_KEY_RE = re.compile(r"^\w+$")
_ID_TOKEN_RE = re.compile(r"/[\w{}\-./:]*[\w}]|\b[A-Za-z]{1,10}-\d+\b|\b\w+(?:[-_]\w+)+\b|\b[a-z]+[A-Z]\w*\b")
_SPLIT_RE = re.compile(r"[_\-/{}.:]+|(?<=[a-z0-9])(?=[A-Z])")


def identifier_tokens(text: str, metadata: dict[str, Any] | None = None) -> str:
    """Text for the `identifiers` column: compound tokens found in `text`/metadata, whole and in parts."""
    sources = [text]
    if metadata:
        sources += [str(metadata[k]) for k in ("api_key", "path") if metadata.get(k)]
    out: list[str] = []
    for src in sources:
        for tok in _ID_TOKEN_RE.findall(src):
            out.append(tok)
            out.extend(p for p in _SPLIT_RE.split(tok) if p)
    return " ".join(out)


def build_match(query: str) -> str:
    """Safe FTS5 MATCH string from user text ('' when nothing searchable)."""
    pieces = [p for p in query.split() if any(c.isalnum() for c in p)]
    if not pieces:
        return ""
    quote = lambda s: '"' + s.replace('"', '""') + '"'
    parts = [quote(p) for p in pieces]
    if len(pieces) > 1:
        parts.append(quote(" ".join(pieces)))
    return " OR ".join(parts)


class SQLiteKeywordStore:
    def __init__(self, path: str | Path | None = None) -> None:
        if path is None:
            from core.config import get_settings

            path = get_settings().db_dir / "keywords.sqlite"
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._local = threading.local()
        self._conns: list[sqlite3.Connection] = []
        with self._lock:
            conn = self._conn()
            conn.executescript(_DDL)
            conn.commit()

    def _conn(self) -> sqlite3.Connection:
        conn = getattr(self._local, "conn", None)
        if conn is None:
            conn = sqlite3.connect(self.path, timeout=30)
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

    @staticmethod
    def _remove(conn: sqlite3.Connection, rows: Sequence[tuple[str, int]]) -> None:
        conn.executemany("DELETE FROM chunks_fts WHERE rowid = ?", [(r[1],) for r in rows])
        conn.executemany("DELETE FROM chunk_rows WHERE id = ?", [(r[0],) for r in rows])

    def upsert(self, ids: Sequence[str], texts: Sequence[str], metadatas: Sequence[dict[str, Any]]) -> None:
        if not (len(ids) == len(texts) == len(metadatas)):
            raise ValueError("ids, texts and metadatas must have the same length")
        if not ids:
            return
        with self._lock:
            conn = self._conn()
            try:
                for id_, text, meta in zip(ids, texts, metadatas):
                    meta = dict(meta or {})
                    old = conn.execute("SELECT id, fts_rowid FROM chunk_rows WHERE id = ?", (id_,)).fetchall()
                    self._remove(conn, old)
                    cur = conn.execute(
                        "INSERT INTO chunks_fts (text, identifiers, id, metadata) VALUES (?, ?, ?, ?)",
                        (text, identifier_tokens(text, meta), id_, json.dumps(meta, ensure_ascii=False)),
                    )
                    doc_id = meta.get("doc_id")
                    conn.execute(
                        "INSERT INTO chunk_rows (id, doc_id, fts_rowid) VALUES (?, ?, ?)",
                        (id_, None if doc_id is None else str(doc_id), cur.lastrowid),
                    )
                conn.commit()
            except Exception:
                conn.rollback()
                raise

    def delete_ids(self, ids: Sequence[str]) -> int:
        """Delete the rows with these chunk ids; returns how many were removed."""
        ids = list(dict.fromkeys(ids))
        removed = 0
        with self._lock:
            conn = self._conn()
            try:
                for start in range(0, len(ids), 500):
                    part = ids[start : start + 500]
                    rows = conn.execute(f"SELECT id, fts_rowid FROM chunk_rows WHERE id IN ({','.join('?' * len(part))})", part).fetchall()
                    self._remove(conn, rows)
                    removed += len(rows)
                conn.commit()
            except Exception:
                conn.rollback()
                raise
        return removed

    def delete_where(self, *, doc_id: str, except_ids: Sequence[str] = ()) -> int:
        """Delete the rows of one document, leaving the ids in `except_ids`; returns how many were removed."""
        if not doc_id:
            raise ValueError("delete_where needs a doc_id")
        keep = set(except_ids)
        with self._lock:
            conn = self._conn()
            try:
                rows = [r for r in conn.execute("SELECT id, fts_rowid FROM chunk_rows WHERE doc_id = ?", (str(doc_id),)).fetchall()
                        if r[0] not in keep]
                self._remove(conn, rows)
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            return len(rows)

    def search(
        self, query: str, k: int = 8, filter: dict[str, Any] | None = None
    ) -> list[tuple[str, str, dict[str, Any], float]]:
        match = build_match(query)
        sql_filter, params = "", []
        for key, value in (filter or {}).items():
            if not _KEY_RE.match(key):
                raise ValueError(f"bad filter key: {key!r}")
            sql_filter += f" AND json_extract(metadata, '$.{key}') = ?"
            params.append(value)
        if not match:
            return []
        rows = self._conn().execute(
            f"SELECT id, text, metadata, bm25(chunks_fts, {_TEXT_WEIGHT}, {_IDENT_WEIGHT}) AS rank "
            f"FROM chunks_fts WHERE chunks_fts MATCH ?{sql_filter} ORDER BY rank LIMIT ?",
            [match, *params, int(k)],
        ).fetchall()
        return [(r[0], r[1], json.loads(r[2]), -float(r[3])) for r in rows]

    def get_many(self, ids: Sequence[str]) -> dict[str, tuple[str, dict[str, Any]]]:
        """{chunk id: (text, metadata)} for the ids that exist (unknown ids are left out)."""
        ids = list(dict.fromkeys(ids))
        out: dict[str, tuple[str, dict[str, Any]]] = {}
        for i in range(0, len(ids), 200):
            part = ids[i : i + 200]
            marks = ",".join("?" * len(part))
            rows = self._conn().execute(
                f"SELECT id, text, metadata FROM chunks_fts WHERE id IN ({marks})", part
            ).fetchall()
            out.update({r[0]: (r[1], json.loads(r[2])) for r in rows})
        return out

    def by_mention(self, api_key: str, limit: int = 10) -> list[tuple[str, str, dict[str, Any], float]]:
        """Chunks whose `apis_mentioned` (comma-joined) lists exactly `api_key`; `POST /v2/a` never matches
        `POST /v2/a/b`. Rows have the same shape as `search` (the score is 0.0)."""
        rows = self._conn().execute(
            "SELECT id, text, metadata FROM chunks_fts "
            "WHERE instr(',' || COALESCE(json_extract(metadata, '$.apis_mentioned'), '') || ',', ?) > 0 LIMIT ?",
            [f",{api_key},", int(limit)],
        ).fetchall()
        return [(r[0], r[1], json.loads(r[2]), 0.0) for r in rows]

    def chunk_refs(self) -> list[tuple[str, str | None, str | None]]:
        """(chunk id, doc id, metadata source) of every row, for scans that must find rows by where they came from."""
        return [(r[0], r[1], r[2]) for r in self._conn().execute(
            "SELECT f.id, c.doc_id, json_extract(f.metadata, '$.source') "
            "FROM chunks_fts AS f LEFT JOIN chunk_rows AS c ON c.fts_rowid = f.rowid").fetchall()]

    def count(self) -> int:
        return self._conn().execute("SELECT COUNT(*) FROM chunk_rows").fetchone()[0]
