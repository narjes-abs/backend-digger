"""Feeds: one per ingest run, built from the records plus the files on disk and the ingest log.

A feed lists its files with their status (failed, flagged, indexed), error, where the original is kept (raw store or
quarantine) and the line of the ingest log that reports the file. The API only passes the query through.
"""

import re
from typing import Any

from core.config import get_settings
from core.ingest.quarantine import safe_name
from core.ingest.raw_store import DEFAULT_CATEGORY, raw_path, raw_relative
from core.logs.log_format import format_value
from core.storage import SQLiteRecordStore

_ORDER = {"failed": 0, "flagged": 1, "indexed": 2}
_LOG_ENTRY = re.compile(r'\] file (?:failed|done) run_id=(\S+) file=("(?:[^"\\]|\\.)*"|\S+)(?: |$)')


def log_lines() -> dict[tuple[str, str], int]:
    """(run_id, quoted file value) -> 1-based line of the `file failed` / `file done` entry in ingest.log."""
    log = get_settings().logs_dir / "ingest.log"
    found: dict[tuple[str, str], int] = {}
    try:
        with log.open(encoding="utf-8", errors="replace") as fh:
            for number, line in enumerate(fh, start=1):
                m = _LOG_ENTRY.search(line)
                if m:
                    found.setdefault((m.group(1), m.group(2)), number)
    except OSError:
        pass
    return found


def _quarantine_dir(run_id: str, name: str, recorded: str | None) -> str | None:
    settings = get_settings()
    if recorded:
        return recorded
    folder = settings.failed_dir / run_id / safe_name(name)
    return f"{settings.failed_dir.name}/{run_id}/{safe_name(name)}" if folder.is_dir() else None


def _file_records(records: SQLiteRecordStore, run: dict[str, Any], lines: dict[tuple[str, str], int]):
    run_id = run["run_id"]
    stages: dict[str, dict[str, dict]] = {}
    for row in records.query("ingest_stages", {"run_id": run_id}):
        stages.setdefault(row["file"], {})[row["stage"]] = row
    errors = {e["file"]: e for e in records.query("ingest_errors", {"run_id": run_id}, order_by="at ASC")}
    flags = {f["file"] for f in records.query("ingest_flags", {"run_id": run_id})}
    out = []
    for name in sorted(set(stages) | set(errors)):
        err = errors.get(name)
        status = "failed" if err else "flagged" if name in flags else "indexed"
        chunks = 0
        if status != "failed":
            chunking = stages.get(name, {}).get("chunking") or {}
            chunks = chunking.get("done") or 0
            if chunking.get("message") == "unchanged":  # skipped this run: the count is on the document record
                doc = next(iter(records.query("documents", {"source": name})), None)
                chunks = (doc or {}).get("chunks") or 0
        has_raw = status != "failed" and raw_path(run_id, name).is_file()
        out.append({
            "name": name,
            "category": DEFAULT_CATEGORY,
            "status": status,
            "chunks": chunks,
            "error": {"stage": err.get("stage"), "code": err["code"], "message": err["message"]} if err else None,
            "raw_path": raw_relative(run_id, name) if has_raw else None,
            "failed_dir": _quarantine_dir(run_id, name, err.get("failed_dir") if err else None)
            if status != "indexed" else None,
            "log_line": lines.get((run_id, format_value(name))),
        })
    out.sort(key=lambda f: (_ORDER[f["status"]], f["name"]))
    return out


def list_feeds(records: SQLiteRecordStore, limit: int = 20, offset: int = 0, files_limit: int = 50) -> list[dict]:
    runs = records.query("ingest_runs", order_by="started_at DESC")[offset:offset + limit]
    lines = log_lines() if runs else {}
    feeds = []
    for run in runs:
        files = _file_records(records, run, lines)
        feeds.append({
            "run_id": run["run_id"],
            "category": DEFAULT_CATEGORY,
            "name": run["name"],
            "started_at": run["started_at"],
            "status": run["status"],
            "files_count": len(files),
            "chunks": run["chunks"],
            "failed": run["failed"],
            "files": files[:files_limit],
        })
    return feeds
