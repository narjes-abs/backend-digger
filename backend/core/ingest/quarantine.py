"""Keep everything that failed or was flagged where a developer can open it later.

Layout: `<failed_dir>/<run_id>/<safe relative name>/` (default `data/failed/...`, git-ignored) holding
- `original.<ext>`: a copy of the file as it was ingested,
- `error.json` (from `save_failed`): code, stage, message, run_id, file, at, original_saved, traceback text if any,
- `flagged.json` (from `save_flagged`): one row per flagged chunk (chunk_index, location, rule, excerpt).
The safe name is the file's path relative to the ingest root with "/" turned into "__" and unusual characters into "_".
Paths are stored relative to the ingest root; text is scrubbed of home-folder paths before it is written.
"""

import json
import re
import shutil
import traceback
from datetime import UTC, datetime
from pathlib import Path

from core.config import REPO_DIR, get_settings
from core.ingest.loaders._common import source_name

_HOME_RE = re.compile(r"/(?:Users|home)/[^/\s\"']+")


def scrub(text: str) -> str:
    """Replace the repo folder with `<repo>` and home-folder paths (this machine's and any other) with `~`."""
    text = text.replace(str(REPO_DIR), "<repo>")
    home = str(Path.home())
    if home and home != "/":
        text = text.replace(home, "~")
    return _HOME_RE.sub("~", text)


def safe_name(source: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]", "_", source.replace("/", "__")).lstrip(".") or "file"


def _folder(run_id: str, file_path: Path, root: Path | None) -> Path:
    folder = get_settings().failed_dir / run_id / safe_name(source_name(Path(file_path), root))
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def _copy_original(file_path: Path, folder: Path) -> bool:
    try:
        shutil.copy2(file_path, folder / f"original{Path(file_path).suffix.lower()}")
        return True
    except OSError:
        return False


def _now() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.") + f"{datetime.now(UTC).microsecond // 1000:03d}Z"


def relative_to_data(folder: Path) -> str:
    """Folder as a path relative to the data dir (e.g. `failed/<run>/<name>`), never an absolute path."""
    settings = get_settings()
    for base in (settings.data_dir, settings.failed_dir.parent):
        try:
            return folder.resolve().relative_to(Path(base).resolve()).as_posix()
        except ValueError:
            continue
    return "/".join(folder.parts[-3:])


def save_failed(
    run_id: str,
    file_path: Path,
    root: Path | None,
    stage: str,
    code: str,
    message: str,
    exc: BaseException | None = None,
) -> Path:
    file_path = Path(file_path)
    folder = _folder(run_id, file_path, Path(root) if root is not None else None)
    saved = _copy_original(file_path, folder)
    error = {
        "run_id": run_id,
        "file": source_name(file_path, Path(root) if root is not None else None),
        "stage": stage,
        "code": code,
        "message": scrub(message),
        "at": _now(),
        "original_saved": saved,
    }
    if exc is not None:
        error["traceback"] = scrub("".join(traceback.format_exception(exc)))
    (folder / "error.json").write_text(json.dumps(error, indent=2, ensure_ascii=False), encoding="utf-8")
    return folder


def save_flagged(run_id: str, file_path: Path, root: Path | None, chunks_with_findings) -> Path:
    """`chunks_with_findings`: iterable of (chunk Document, list of Finding)."""
    file_path = Path(file_path)
    root_path = Path(root) if root is not None else None
    folder = _folder(run_id, file_path, root_path)
    _copy_original(file_path, folder)
    rows = [
        {
            "chunk_index": chunk.metadata.get("chunk_index"),
            "location": chunk.metadata.get("location"),
            "rule": f.rule,
            "excerpt": scrub(f.excerpt),
        }
        for chunk, findings in chunks_with_findings
        for f in findings
    ]
    payload = {"run_id": run_id, "file": source_name(file_path, root_path), "at": _now(), "flagged": rows}
    (folder / "flagged.json").write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return folder
