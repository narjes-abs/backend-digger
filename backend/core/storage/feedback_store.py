"""FeedbackStore: every chat turn's answer and the thumbs up / down on it, in `<db_dir>/feedback.sqlite` (stdlib sqlite3).

Two tables: `answers` (one row per turn, written when the turn ends: question, structured answer, plain text, result
ids, answer-check outcome) and `feedback` (one row per rating). Feedback for an unknown message id is still stored.
One connection per call, closed after use; writes serialised by a module-level lock (stores are made per call) plus
sqlite's own busy timeout (low volume: one write per turn or click).
"""

import json
import sqlite3
import threading
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

_DDL = """
CREATE TABLE IF NOT EXISTS answers (
  message_id TEXT PRIMARY KEY, session_id TEXT, created_at TEXT, question TEXT, answer_json TEXT, answer_text TEXT,
  result_ids_json TEXT, check_status TEXT, attempts INTEGER, reasons TEXT, check_ms INTEGER);
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, rating TEXT, comment TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS feedback_message ON feedback (message_id);
"""


_WRITE_LOCK = threading.Lock()


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class FeedbackStore:
    def __init__(self, path: str | Path | None = None) -> None:
        if path is None:
            from core.config import get_settings

            path = get_settings().db_dir / "feedback.sqlite"
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with _WRITE_LOCK:
            conn = self._conn()
            try:
                conn.executescript(_DDL)
            finally:
                conn.close()

    def _conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=30)
        conn.row_factory = sqlite3.Row
        return conn

    def _write(self, sql: str, params: tuple) -> None:
        with _WRITE_LOCK:
            conn = self._conn()
            try:
                with conn:
                    conn.execute(sql, params)
            finally:
                conn.close()

    def save_answer(self, message_id: str, session_id: str, question: str, answer: dict[str, Any] | None, text: str,
                    result_ids: list[str], check: dict[str, Any] | None) -> None:
        check = check or {}
        self._write(
            "INSERT OR REPLACE INTO answers (message_id, session_id, created_at, question, answer_json, answer_text, "
            "result_ids_json, check_status, attempts, reasons, check_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (message_id, session_id, _now(), question, json.dumps(answer, ensure_ascii=False) if answer else None, text,
             json.dumps(result_ids), check.get("status"), check.get("attempts"), ",".join(check.get("reasons") or []),
             round(check.get("ms") or 0)))

    def add_feedback(self, message_id: str, session_id: str, rating: str, comment: str | None = None) -> str:
        fid = uuid.uuid4().hex
        self._write("INSERT INTO feedback (id, message_id, session_id, rating, comment, created_at) VALUES (?,?,?,?,?,?)",
                    (fid, message_id, session_id, rating, comment, _now()))
        return fid

    def answer(self, message_id: str) -> dict[str, Any] | None:
        conn = self._conn()
        try:
            row = conn.execute("SELECT * FROM answers WHERE message_id=?", (message_id,)).fetchone()
        finally:
            conn.close()
        return dict(row) if row else None

    def feedback(self, message_id: str | None = None) -> list[dict[str, Any]]:
        conn = self._conn()
        try:
            if message_id is None:
                rows = conn.execute("SELECT * FROM feedback ORDER BY created_at").fetchall()
            else:
                rows = conn.execute("SELECT * FROM feedback WHERE message_id=? ORDER BY created_at", (message_id,)).fetchall()
        finally:
            conn.close()
        return [dict(r) for r in rows]

    # ---- reading for analytics (core/analytics/answers.py) ------------------------------------------------------

    def answers_between(self, since: str | None = None, until: str | None = None) -> list[dict[str, Any]]:
        """Answer rows with `since <= created_at < until` (ISO UTC strings, same format as stored), oldest first."""
        sql, params = "SELECT * FROM answers WHERE 1=1", []
        if since:
            sql, params = sql + " AND created_at >= ?", [*params, since]
        if until:
            sql, params = sql + " AND created_at < ?", [*params, until]
        conn = self._conn()
        try:
            rows = conn.execute(sql + " ORDER BY created_at", params).fetchall()
        finally:
            conn.close()
        return [dict(r) for r in rows]

    def ratings(self, rating: str | None = None, since: str | None = None, until: str | None = None,
                limit: int | None = None, chat_only: bool = False) -> list[dict[str, Any]]:
        """Ratings, newest first, each with its answer's question, answer JSON and check outcome (None when the
        message id is unknown). Optional filters: rating (up | down), a created_at window, and `chat_only` (leave
        out evaluation sessions `eval-*`, before the limit)."""
        sql = ("SELECT f.message_id, f.session_id, f.rating, f.comment, f.created_at, a.question, a.answer_json, "
               "a.check_status, a.reasons, a.created_at AS answer_at FROM feedback f "
               "LEFT JOIN answers a ON a.message_id = f.message_id WHERE 1=1")
        params: list[Any] = []
        if rating:
            sql, params = sql + " AND f.rating = ?", [*params, rating]
        if chat_only:
            sql += " AND (f.session_id IS NULL OR f.session_id NOT LIKE 'eval-%')"
        if since:
            sql, params = sql + " AND f.created_at >= ?", [*params, since]
        if until:
            sql, params = sql + " AND f.created_at < ?", [*params, until]
        sql += " ORDER BY f.created_at DESC"
        if limit is not None:
            sql, params = sql + " LIMIT ?", [*params, int(limit)]
        conn = self._conn()
        try:
            rows = conn.execute(sql, params).fetchall()
        finally:
            conn.close()
        return [dict(r) for r in rows]
