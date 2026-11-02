"""A small registry of background jobs that report progress and can be polled (`GET /jobs/{id}`).

A job is a state machine: `running` -> `done` | `failed`, nothing else. `fn(progress)` runs in a daemon thread;
`progress(done, total, message)` updates the job. A return value that is a dict becomes the job's `result`; an
exception ends the job as `failed` with a readable `error` (no file paths). Readers get copies, never the live job.
"""

import threading
from collections.abc import Callable
from dataclasses import asdict, dataclass, replace
from typing import Any
from uuid import uuid4

from core.ingest.errors import path_safe
from core.logs import get_logger, log_event
from core.timeutil import now_ms

KEEP_FINISHED = 50
STATUSES = ("running", "done", "failed")

Progress = Callable[..., None]


@dataclass(frozen=True)
class Job:
    id: str
    kind: str
    status: str = "running"
    done: int = 0
    total: int = 0
    message: str = ""
    result: dict[str, Any] | None = None
    error: str | None = None
    started_at: str = ""
    updated_at: str = ""

    def public(self) -> dict[str, Any]:
        return asdict(self)


class JobRegistry:
    def __init__(self, keep_finished: int = KEEP_FINISHED) -> None:
        self._jobs: dict[str, Job] = {}  # insertion order = start order
        self._lock = threading.Lock()
        self._keep = keep_finished

    def get(self, job_id: str) -> Job | None:
        with self._lock:
            return self._jobs.get(job_id)

    def submit(self, kind: str, fn: Callable[[Progress], dict[str, Any] | None]) -> Job:
        now = now_ms()
        job = Job(uuid4().hex[:12], kind, started_at=now, updated_at=now)
        with self._lock:
            self._jobs[job.id] = job
        threading.Thread(target=self._run, args=(job, fn), daemon=True, name=f"job-{kind}").start()
        return job

    def _update(self, job_id: str, **changes: Any) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None or job.status != "running":  # a finished job never changes again
                return
            self._jobs[job_id] = replace(job, updated_at=now_ms(), **changes)

    def _run(self, job: Job, fn: Callable[[Progress], dict[str, Any] | None]) -> None:
        def progress(done: int, total: int, message: str = "") -> None:
            self._update(job.id, done=done, total=total, message=message)

        try:
            result = fn(progress)
            self._update(job.id, status="done", result=result if isinstance(result, dict) else None)
        except Exception as exc:  # noqa: BLE001  a crashed job must end as failed, never stay running
            error = f"{type(exc).__name__}: {path_safe(str(exc))}" if str(exc) else type(exc).__name__
            log_event(get_logger("api"), "ERROR", "job failed", job=job.id, kind=job.kind, error=error)
            self._update(job.id, status="failed", error=error)
        self._prune()

    def _prune(self) -> None:
        with self._lock:
            finished = [k for k, j in self._jobs.items() if j.status != "running"]
            for k in finished[: max(0, len(finished) - self._keep)]:
                del self._jobs[k]
