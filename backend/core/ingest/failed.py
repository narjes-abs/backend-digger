"""Failed ingest items for the console: error and flag records joined with the quarantine folders and run labels."""

from pathlib import Path
from typing import Any

from core.config import get_settings
from core.ingest.quarantine import safe_name
from core.logs.reader import run_index
from core.storage import SQLiteRecordStore


def files_in(data_dir: Path, failed_dir: Path, rel: str | None) -> list[str]:
    """Files inside a quarantine folder, as paths relative to the data dir (usable with /ingest/failed/file)."""
    if not rel:
        return []
    folder = (data_dir / rel).resolve()
    if not folder.is_relative_to(failed_dir.resolve()) or not folder.is_dir():
        return []
    base = data_dir.resolve()
    return sorted(p.relative_to(base).as_posix() for p in folder.iterdir() if p.is_file())


def list_failed(records: SQLiteRecordStore) -> dict[str, list[dict[str, Any]]]:
    """{errors, flags}, newest first; each item gets `failed_dir`, `files`, `run_name` and `source`."""
    settings = get_settings()
    errors = records.query("ingest_errors", order_by="at DESC")
    flags = records.query("ingest_flags", order_by="at DESC")
    for f in flags:  # flags are stored without a folder; it follows the quarantine layout
        rel = f"{settings.failed_dir.name}/{f['run_id']}/{safe_name(f['file'])}"
        f["failed_dir"] = rel if (settings.failed_dir / f["run_id"] / safe_name(f["file"])).is_dir() else None
    for e in errors:
        e["failed_dir"] = e.get("failed_dir") or None
    names = run_index()
    for item in (*errors, *flags):
        item["files"] = files_in(settings.data_dir, settings.failed_dir, item["failed_dir"])
        item.update(names.get(item["run_id"], {"run_name": "", "source": ""}))  # the run's label, from the logs
    return {"errors": errors, "flags": flags}
