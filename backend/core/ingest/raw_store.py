"""Keep the original of every successfully ingested file.

Layout: `<raw_dir>/<run_id>/<safe relative name>` (default `data/raw/...`), the same safe name as the quarantine
folders (`quarantine.safe_name`, one name per source) but the file itself, with its own extension, instead of a folder. Failed files are
not stored here: they stay in `data/failed/`. Paths handed to callers are relative to the data dir
(e.g. `raw/<run_id>/a.md`), never absolute.
"""

import shutil
from pathlib import Path

from core.config import get_settings
from core.ingest.loaders._common import source_name
from core.ingest.quarantine import name_variants, safe_name

DEFAULT_CATEGORY = "file"  # the only feed category so far (txt/md, json, tex, pdf); others come later


def raw_path(run_id: str, source: str) -> Path:
    """Where the original of `source` (name relative to the ingest root) lives for this run."""
    return get_settings().raw_dir / run_id / safe_name(source)


def existing_raw(run_id: str, source: str) -> Path | None:
    """The kept original of `source` in this run, under its current name or the older lossy one; None if there is none."""
    base = get_settings().raw_dir / run_id
    return next((p for n in name_variants(source) if (p := base / n).is_file()), None)


def raw_relative(run_id: str, source: str) -> str:
    """The same location relative to the data dir, usable with `GET /ingest/raw/file?path=`."""
    settings = get_settings()
    path = existing_raw(run_id, source) or raw_path(run_id, source)
    try:
        return path.relative_to(settings.data_dir).as_posix()
    except ValueError:
        return f"{settings.raw_dir.name}/{run_id}/{safe_name(source)}"


def save_raw(run_id: str, file_path: Path, root: Path | None) -> Path:
    """Copy the original into the raw store and return the copy's path. Raises OSError if it cannot."""
    file_path = Path(file_path)
    target = raw_path(run_id, source_name(file_path, Path(root) if root is not None else None))
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(file_path, target)
    return target
