"""Feeds: one per ingest run, built from the records plus the files on disk and the ingest log.

A feed lists its files with their status (failed, flagged, indexed), error, where the original is kept (raw store or
quarantine) and the line of the ingest log that reports the file. The API only passes the query through.
"""

from typing import Any

from core.config import get_settings
from core.ingest.errors import path_safe
from core.ingest.quarantine import name_variants
from core.ingest.raw_store import DEFAULT_CATEGORY, existing_raw, raw_relative
from core.logs.reader import find_entries
from core.privacy import scrub
from core.storage import SQLiteRecordStore

_ORDER = {"failed": 0, "flagged": 1, "indexed": 2}


def file_entries() -> dict[tuple[str, str], dict[str, Any]]:
    """(run_id, file name) -> {line, phase} of the `file failed` / `file done` entry in ingest.log, numbered as the Logs view does."""
    found: dict[tuple[str, str], dict[str, Any]] = {}
    for e in find_entries("ingest", ("file failed", "file done")):
        run_id, name = e["fields"].get("run_id"), e["fields"].get("file")
        if run_id and name is not None:
            found.setdefault((run_id, name), {"line": e["line"], "phase": e["fields"].get("phase", "")})
    return found


def log_lines() -> dict[tuple[str, str], int]:
    """(run_id, file name) -> line of the `file failed` / `file done` entry in ingest.log."""
    return {key: v["line"] for key, v in file_entries().items()}


def _quarantine_dir(run_id: str, name: str, recorded: str | None) -> str | None:
    settings = get_settings()
    if recorded:
        return recorded
    found = next((n for n in name_variants(name) if (settings.failed_dir / run_id / n).is_dir()), None)
    return f"{settings.failed_dir.name}/{run_id}/{found}" if found else None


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
        has_raw = status != "failed" and existing_raw(run_id, name) is not None
        out.append({
            "name": name,
            "category": DEFAULT_CATEGORY,
            "status": status,
            "chunks": chunks,
            "error": {"stage": err.get("stage"), "code": err["code"], "message": path_safe(err["message"])} if err else None,
            "raw_path": raw_relative(run_id, name) if has_raw else None,
            "failed_dir": _quarantine_dir(run_id, name, err.get("failed_dir") if err else None)
            if status != "indexed" else None,
            "log_line": lines.get((run_id, name)),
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


def current_flags(records: SQLiteRecordStore) -> list[dict[str, Any]]:
    """Safety-scan flags that still describe the indexed chunks: one row per (file, chunk, rule).

    A flagged chunk is held out of the index (see quarantine), so flags are per chunk, not per file. Flags of an older run
    are stale once a later run chunked the same file again (a skipped "unchanged" run does not count): only the flags of
    each file's latest chunking run are returned, in file and chunk order. The excerpt is scrubbed of home-folder paths.
    """
    started = {r["run_id"]: r["started_at"] for r in records.query("ingest_runs")}
    latest: dict[str, str] = {}
    for st in records.query("ingest_stages", {"stage": "chunking"}):
        run_id, name = st["run_id"], st["file"]
        if st.get("message") == "unchanged" or run_id not in started:
            continue
        if name not in latest or started[run_id] > started[latest[name]]:
            latest[name] = run_id
    rows = [
        {"file": f["file"], "chunk_index": f["chunk_index"], "location": f["location"], "rule": f["rule"],
         "excerpt": scrub(f["excerpt"] or ""), "run_id": f["run_id"]}
        for f in records.query("ingest_flags")
        if latest.get(f["file"]) == f["run_id"]
    ]
    rows.sort(key=lambda r: (r["file"], -1 if r["chunk_index"] is None else r["chunk_index"], r["rule"]))
    return rows
