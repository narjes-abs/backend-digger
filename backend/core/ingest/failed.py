"""Failed ingest items for the console: error and flag records joined with the quarantine folders and run labels."""

from pathlib import Path
from typing import Any

from core.config import get_settings
from core.ingest.errors import path_safe
from core.ingest.feeds import file_entries
from core.ingest.quarantine import name_variants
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
    """{errors, flags}, newest first; each item gets `failed_dir`, `files`, `run_name` and `source`; errors also `log_line` and `phase`."""
    settings = get_settings()
    errors = records.query("ingest_errors", order_by="at DESC")
    flags = records.query("ingest_flags", order_by="at DESC")
    for f in flags:  # flags are stored without a folder; it follows the quarantine layout
        found = next((n for n in name_variants(f["file"]) if (settings.failed_dir / f["run_id"] / n).is_dir()), None)
        f["failed_dir"] = f"{settings.failed_dir.name}/{f['run_id']}/{found}" if found else None
    entries = file_entries()
    for e in errors:
        e["failed_dir"] = e.get("failed_dir") or None
        e["message"] = path_safe(e.get("message") or "")  # older records stored the full path of the file
        at = entries.get((e["run_id"], e["file"]), {})
        e["log_line"], e["phase"] = at.get("line"), at.get("phase", "")  # the step shown next to the run, as in the Logs view
    names = run_index()
    for item in (*errors, *flags):
        item["files"] = files_in(settings.data_dir, settings.failed_dir, item["failed_dir"])
        item.update(names.get(item["run_id"], {"run_name": "", "source": ""}))  # the run's label, from the logs
    return {"errors": errors, "flags": flags}
