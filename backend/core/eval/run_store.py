"""Eval run storage: SQLite (data/db/eval.sqlite) with a JSON export per finished run (data/eval/runs/<id>.json)."""

import json
import sqlite3
from pathlib import Path
from typing import Any

from core.config import get_settings
from core.eval.compare import answer_format, run_testset

_DDL = """
CREATE TABLE IF NOT EXISTS eval_runs (
  run_id TEXT PRIMARY KEY, label TEXT, started_at TEXT, finished_at TEXT, status TEXT,
  done INTEGER DEFAULT 0, total INTEGER DEFAULT 0, config TEXT, summary TEXT, rows TEXT, error TEXT);
"""


class EvalRunStore:
    def __init__(self, db_path: Path | None = None, export_dir: Path | None = None) -> None:
        s = get_settings()
        self.db_path = Path(db_path or s.db_dir / "eval.sqlite")
        self.export_dir = Path(export_dir or s.data_dir / "eval" / "runs")
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        with self._conn() as c:
            c.executescript(_DDL)

    def _conn(self) -> sqlite3.Connection:
        c = sqlite3.connect(self.db_path, timeout=30)
        c.row_factory = sqlite3.Row
        return c

    def create(self, run: dict[str, Any]) -> None:
        with self._conn() as c:
            c.execute(
                "INSERT OR REPLACE INTO eval_runs (run_id, label, started_at, status, done, total, config)"
                " VALUES (?,?,?,?,?,?,?)",
                (run["run_id"], run.get("label", ""), run["started_at"], run.get("status", "running"),
                 run.get("done", 0), run.get("total", 0), json.dumps(run["config"])),
            )

    def progress(self, run_id: str, done: int, total: int) -> None:
        with self._conn() as c:
            c.execute("UPDATE eval_runs SET done=?, total=? WHERE run_id=?", (done, total, run_id))

    def finish(self, run: dict[str, Any]) -> None:
        with self._conn() as c:
            c.execute(
                "UPDATE eval_runs SET finished_at=?, status=?, done=?, total=?, summary=?, rows=?, error=?, config=? WHERE run_id=?",
                (run.get("finished_at"), run["status"], run.get("done", 0), run.get("total", 0),
                 json.dumps(run.get("summary")), json.dumps(run.get("rows", [])), run.get("error"), json.dumps(run["config"]), run["run_id"]),
            )
        self.export_dir.mkdir(parents=True, exist_ok=True)
        (self.export_dir / f"{run['run_id']}.json").write_text(
            json.dumps(run, indent=2, ensure_ascii=False), encoding="utf-8")

    @staticmethod
    def _run(r: sqlite3.Row, full: bool) -> dict[str, Any]:
        run: dict[str, Any] = {
            "run_id": r["run_id"], "label": r["label"], "started_at": r["started_at"], "finished_at": r["finished_at"],
            "status": r["status"], "done": r["done"], "total": r["total"], "config": json.loads(r["config"]),
            "summary": json.loads(r["summary"]) if r["summary"] else None, "error": r["error"],
        }
        run["answer_format"] = answer_format(run)
        rows = json.loads(r["rows"]) if (full or not (run["config"] or {}).get("testset")) and r["rows"] else []
        run["testset"] = run_testset({**run, "rows": rows})  # recorded id, else (older runs) from the rows' questions
        if full:
            run["rows"] = rows
        return run

    def get(self, run_id: str) -> dict[str, Any] | None:
        with self._conn() as c:
            r = c.execute("SELECT * FROM eval_runs WHERE run_id=?", (run_id,)).fetchone()
        return self._run(r, True) if r else None

    def list(self) -> list[dict[str, Any]]:
        with self._conn() as c:
            rows = c.execute("SELECT * FROM eval_runs ORDER BY started_at DESC").fetchall()
        return [self._run(r, False) for r in rows]

    def delete(self, run_id: str) -> bool:
        with self._conn() as c:
            n = c.execute("DELETE FROM eval_runs WHERE run_id=?", (run_id,)).rowcount
        (self.export_dir / f"{run_id}.json").unlink(missing_ok=True)
        return n > 0

    def fail_stale(self) -> int:
        """Mark runs left 'running' by a stopped process as failed (call at startup)."""
        with self._conn() as c:
            return c.execute(
                "UPDATE eval_runs SET status='failed', error='interrupted (server stopped)' WHERE status='running'"
            ).rowcount
