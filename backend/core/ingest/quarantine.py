"""Keep everything that failed or was flagged where a developer can open it later.

Layout: `<failed_dir>/<run_id>/<safe relative name>/` (default `data/failed/...`, git-ignored) holding
- `original.<ext>`: a copy of the file as it was ingested,
- `error.json` (from `save_failed`): code, stage, message, run_id, file, at, original_saved, traceback text if any,
- `flagged.json` (from `save_flagged`): one row per flagged chunk (chunk_index, location, rule, excerpt).
The safe name is the file's path relative to the ingest root with "/" turned into "__" and unusual characters into "_"; a name that
needed any change also carries `~<doc id>`, so two different files never share a folder (older folders without it stay readable).
Paths are stored relative to the ingest root; text is scrubbed of home-folder paths before it is written.
"""

import json
import os
import re
import shutil
import traceback
from pathlib import Path

from core.config import get_settings
from core.ingest.loaders._common import make_doc_id, source_name
from core.privacy import scrub
from core.timeutil import now_ms as _now


def legacy_safe_name(source: str) -> str:
    """The lossy name older versions used (`My Notes.md` and `My_Notes.md` collide). Kept to read old folders and files."""
    return re.sub(r"[^A-Za-z0-9._-]", "_", source.replace("/", "__")).lstrip(".") or "file"


def safe_name(source: str) -> str:
    """A file-system name that differs for every source. A plain name is kept as it is; any other name gets
    `~<doc id>` before its extension, and `~` never appears in a plain name, so the two kinds cannot meet."""
    plain = legacy_safe_name(source)
    if plain == source:  # nothing was changed: no folder part, no odd character, no leading dot
        return plain
    stem, ext = os.path.splitext(plain)
    return f"{stem}~{make_doc_id(source)}{ext}"


def name_variants(source: str) -> list[str]:
    """Names a source may be stored under: the current one first, then the older lossy one."""
    return list(dict.fromkeys((safe_name(source), legacy_safe_name(source))))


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
