"""Plan a re-index: pick the documents, find their kept originals, stage copies, and build one job per source."""

import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import uuid4

from core.config import get_settings
from core.ingest.catalog import DEFAULT_SOURCE, find_original, valid_doc_id
from core.ingest.live import Job
from core.ingest.loaders._common import make_doc_id
from core.storage import SQLiteRecordStore
from core.timeutil import now_ms as _now

NO_ORIGINAL = "No original file is kept for the selected documents, so they cannot be re-indexed."


class ReindexRejected(Exception):
    """The request cannot be planned. `not_found` is True when the named documents do not exist (else: bad input)."""

    def __init__(self, message: str, not_found: bool = False):
        super().__init__(message)
        self.not_found = not_found


@dataclass
class ReindexPlan:
    jobs: list[Job]
    skipped: list[dict[str, Any]]  # documents left out: {doc_id, name, reason}


def discard_jobs(jobs: list[Job]) -> None:
    """Remove the staging folders of jobs that will not run."""
    for j in jobs:
        if j.cleanup:
            shutil.rmtree(j.cleanup, ignore_errors=True)


def staging_root() -> Path:
    return get_settings().data_dir / "uploads"


def staging_dir(run_id: str) -> Path:
    """Where a run's files wait to be ingested (uploads and re-index copies alike)."""
    return staging_root() / run_id


def fail_stale_runs(records: SQLiteRecordStore, active_run_ids: set[str] = frozenset()) -> int:
    """Mark runs left 'running' by a stopped process (and their running stages) as failed and remove their staging folders.

    Call at startup. Runs in `active_run_ids` belong to this process and are left alone. Returns the number of runs failed.
    """
    stale = [r["run_id"] for r in records.query("ingest_runs", {"status": "running"}) if r["run_id"] not in active_run_ids]
    for run_id in stale:
        now = _now()
        for doc in records.query("documents", {"last_run_id": run_id, "status": "indexing"}):  # died while writing its chunks
            records.update("documents", doc["doc_id"], {"status": "failed", "error_code": "interrupted"})
        for st in records.query("ingest_stages", {"run_id": run_id, "status": "running"}):
            records.update("ingest_stages", (run_id, st["file"], st["stage"]), {"status": "failed", "updated_at": now})
        records.update("ingest_runs", run_id, {"status": "failed", "finished_at": now})
        records.insert("ingest_errors", {"run_id": run_id, "file": "", "code": "interrupted", "at": now,
                                         "message": "The run was interrupted (the backend restarted)."})
        shutil.rmtree(staging_dir(run_id), ignore_errors=True)
    return len(stale)


def plan_reindex(records: SQLiteRecordStore, doc_ids: list[str] | None, files: list[str] | None,
                 force: bool = False, step_delay_s: float = 0.0) -> ReindexPlan:
    """Jobs that re-index the wanted documents (all when none are named), one per source, from copies of their originals.

    Raises ReindexRejected for a bad id, unknown documents, or when no original is kept. Staging folders are removed on error.
    """
    wanted = {*(doc_ids or []), *(make_doc_id(f) for f in (files or []))}
    if any(not valid_doc_id(d) for d in wanted):
        raise ReindexRejected("A document id is not valid.")
    docs = [d for d in records.query("documents", order_by="doc_id") if not wanted or d["doc_id"] in wanted]
    if not docs:
        raise ReindexRejected("Document not found." if wanted else "There are no documents to re-index.", not_found=bool(wanted))
    run_names = {r["run_id"]: r["name"] or DEFAULT_SOURCE for r in records.query("ingest_runs")}
    by_source: dict[str, list[tuple[dict, Path]]] = {}
    skipped: list[dict[str, Any]] = []
    for d in docs:
        original = find_original(d["source"], d.get("last_run_id"), d.get("sha256"), d.get("status") == "failed")
        if original is None:
            skipped.append({"doc_id": d["doc_id"], "name": d["source"], "reason": "The original file is not kept."})
            continue
        by_source.setdefault(run_names.get(d.get("last_run_id") or "", DEFAULT_SOURCE), []).append((d, original))
    if not by_source:
        raise ReindexRejected(NO_ORIGINAL)
    jobs: list[Job] = []
    try:
        for name, items in by_source.items():
            run_id = uuid4().hex[:12]
            folder = staging_dir(run_id)
            folder.mkdir(parents=True)
            paths, sources = [], []
            for d, original in items:
                rel = Path(d["source"])
                target = folder / rel
                if rel.is_absolute() or not target.resolve().is_relative_to(folder.resolve()):
                    skipped.append({"doc_id": d["doc_id"], "name": d["source"], "reason": "The file name is not valid."})
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(original, target)
                paths.append(target)
                sources.append(d["source"])
            jobs.append(Job(run_id, name, paths, folder, sources, force=force, cleanup=folder, step_delay_s=step_delay_s))
        jobs = [j for j in jobs if j.paths]
        if not jobs:
            raise ReindexRejected(NO_ORIGINAL)
    except BaseException:
        discard_jobs(jobs)
        raise
    return ReindexPlan(jobs, skipped)
