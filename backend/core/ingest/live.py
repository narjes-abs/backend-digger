"""Live ingest runs for the API: start a run in a background thread, keep its events, replay them to late clients.

Events are the contract events wrapped as `{v, session_id (= run id), seq, type, data}`. A client that connects
after a run (or after a restart) gets the same events rebuilt from the records (stages, errors, summary).
"""

import shutil
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from langchain_core.embeddings import Embeddings

from core.ingest.pipeline import STAGES, run_ingest
from core.logs import get_logger, log_event
from core.logs.run_context import run_context
from core.storage import ChromaVectorStore, SQLiteKeywordStore, SQLiteRecordStore
from core.timeutil import now_ms as _now

KEEP_FINISHED = 50


@dataclass
class Job:
    run_id: str
    name: str
    paths: list[Path]
    root: Path
    files: list[str]
    force: bool = False
    step_delay_s: float = 0.0  # slow motion: seconds to wait between progress events
    cleanup: Path | None = None  # staging folder, removed when the job ends


@dataclass
class LiveRun:
    run_id: str
    files: list[str]
    events: list[dict[str, Any]] = field(default_factory=list)
    finished: bool = False


def wrap(run_id: str, seq: int, event_type: str, data: dict[str, Any]) -> dict[str, Any]:
    return {"v": 1, "session_id": run_id, "seq": seq, "type": event_type, "data": data}


class LiveRuns:
    def __init__(self) -> None:
        self._runs: dict[str, LiveRun] = {}
        self._lock = threading.Lock()

    def get(self, run_id: str) -> LiveRun | None:
        with self._lock:
            return self._runs.get(run_id)

    def snapshot(self, run_id: str, start: int) -> tuple[list[dict[str, Any]], bool] | None:
        """(events from index `start`, run finished) or None when this process does not know the run."""
        with self._lock:
            run = self._runs.get(run_id)
            return None if run is None else (run.events[start:], run.finished)

    def active_files(self) -> set[str]:
        with self._lock:
            return {f for r in self._runs.values() if not r.finished for f in r.files}

    def _add(self, run: LiveRun) -> None:
        with self._lock:
            self._runs[run.run_id] = run
            finished = [k for k, r in self._runs.items() if r.finished]
            for k in finished[:-KEEP_FINISHED]:
                del self._runs[k]

    def _push(self, run: LiveRun, event_type: str, data: dict[str, Any]) -> None:
        with self._lock:
            run.events.append(wrap(run.run_id, len(run.events), event_type, data))

    def submit(
        self,
        jobs: list[Job],
        embeddings: Embeddings | None,
        vector: ChromaVectorStore,
        keyword: SQLiteKeywordStore,
        records: SQLiteRecordStore,
    ) -> None:
        """Register every job now (so its events can be read at once) and run them one after another."""
        runs = [LiveRun(j.run_id, list(j.files)) for j in jobs]
        for run in runs:
            self._add(run)
        threading.Thread(
            target=self._work, args=(jobs, runs, embeddings, vector, keyword, records), daemon=True,
            name="ingest-live").start()

    def _work(self, jobs, runs, embeddings, vector, keyword, records) -> None:
        for job, run in zip(jobs, runs, strict=True):
            try:
                self._run_one(job, run, embeddings, vector, keyword, records)
            finally:
                if job.cleanup is not None:
                    shutil.rmtree(job.cleanup, ignore_errors=True)
                with self._lock:
                    run.finished = True

    def _run_one(self, job: Job, run: LiveRun, embeddings, vector, keyword, records) -> None:
        with run_context(job.run_id, "Ingest", "console"):
            self._run_one_logged(job, run, embeddings, vector, keyword, records)

    def _run_one_logged(self, job: Job, run: LiveRun, embeddings, vector, keyword, records) -> None:
        got_done = False
        try:
            for event in run_ingest(
                job.paths, root=job.root, name=job.name, embeddings=embeddings, vector_store=vector,
                record_store=records, keyword_store=keyword, force=job.force, run_id=job.run_id,
                step_delay_s=job.step_delay_s,
            ):
                got_done = got_done or event.type == "ingest_done"
                self._push(run, event.type, event.data.model_dump())
        except Exception as exc:  # noqa: BLE001  a crashed run must still end its stream with a readable error
            log_event(get_logger("ingest"), "ERROR", "run crashed", run_id=job.run_id, error=f"{type(exc).__name__}: {exc}")
            records.update("ingest_runs", job.run_id, {"status": "failed", "finished_at": _now()})
            self._push(run, "ingest_error", {"file": "", "code": "run_failed",
                                             "message": f"The run stopped unexpectedly ({type(exc).__name__})."})
            if not got_done:
                self._push(run, "ingest_done", {"files": len(job.files), "chunks": 0, "failed": len(job.files)})




def replay_events(records: SQLiteRecordStore, run_id: str) -> list[dict[str, Any]] | None:
    """Events of a finished (or older) run rebuilt from the records; None when the run is unknown."""
    run = records.get("ingest_runs", run_id)
    if run is None:
        return None
    rows = records.query("ingest_stages", {"run_id": run_id}, order_by="updated_at")
    by_file: dict[str, dict[str, dict]] = {}
    for r in rows:
        by_file.setdefault(r["file"], {})[r["stage"]] = r
    items: list[tuple[str, dict[str, Any]]] = []
    for file, stages in by_file.items():
        for stage in STAGES:
            r = stages.get(stage)
            if r:
                items.append(("ingest_progress", {"file": file, "stage": stage, "status": r["status"], "done": r["done"] or 0,
                                                  "total": r["total"] or 0, "message": r["message"] or ""}))
    for e in records.query("ingest_errors", {"run_id": run_id}, order_by="at"):
        items.append(("ingest_error", {"file": e["file"], "code": e["code"], "message": e["message"]}))
    if run["status"] == "running":  # the process that ran it is gone (this one does not know the run)
        items.append(("ingest_error", {"file": "", "code": "interrupted", "message": "The run was interrupted (the backend restarted)."}))
    if run["status"] in ("done", "failed", "running"):
        items.append(("ingest_done", {"files": run["files"] or 0, "chunks": run["chunks"] or 0, "failed": run["failed"] or 0}))
    return [wrap(run_id, i, t, d) for i, (t, d) in enumerate(items)]

