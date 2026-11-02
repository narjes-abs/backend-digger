"""Background queue for the Data sources duplicates list: the owner's selection becomes one job, run off the request path.

One job at a time. A job is a list of items that run in the given order by a single worker thread; the counting unit is
the single action (a document removal or merge is 1, a chunks item is one per pair). A failing item is recorded and
never stops the rest. State is in memory (the last KEEP_FINISHED finished jobs stay readable); a client polls it.
The work itself is an injected `execute(item) -> ItemOutcome`, so this module knows no stores.
"""

import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Annotated, Any, Literal
from uuid import uuid4

from pydantic import BaseModel, Field, model_validator

from core.logs import get_logger, log_event
from core.timeutil import now_ms

KEEP_FINISHED = 5
MAX_ITEMS = 3000
MAX_PAIRS_TOTAL = 20000

JobState = Literal["queued", "running", "done", "done_with_failures"]


class ChunkPair(BaseModel):
    keep_id: str = Field(min_length=1, max_length=300)  # chunk ids, as GET /vectors/map lists them
    drop_id: str = Field(min_length=1, max_length=300)


class MergeCounts(BaseModel):
    chunks_moved: int = Field(ge=0)
    chunks_dropped: int = Field(ge=0)


class RemoveDocumentItem(BaseModel):
    kind: Literal["remove_document"]
    doc_id: str
    label: str = Field(min_length=1, max_length=200)  # shown to the owner

    @property
    def size(self) -> int:
        return 1


class MergeDocumentsItem(BaseModel):
    kind: Literal["merge_documents"]
    keep_id: str
    drop_id: str
    expected: MergeCounts  # the counts of the preview the owner confirmed
    label: str = Field(min_length=1, max_length=200)

    @property
    def size(self) -> int:
        return 1


class ChunksItem(BaseModel):
    kind: Literal["chunks"]
    action: Literal["remove", "merge"]
    pairs: list[ChunkPair] = Field(min_length=1, max_length=100)
    expected_removed: int = Field(ge=0)  # at most this many chunks were confirmed for removal
    label: str = Field(min_length=1, max_length=200)

    @property
    def size(self) -> int:
        return len(self.pairs)


Item = Annotated[RemoveDocumentItem | MergeDocumentsItem | ChunksItem, Field(discriminator="kind")]


class DedupeJobRequest(BaseModel):
    items: list[Item] = Field(min_length=1, max_length=MAX_ITEMS)

    @model_validator(mode="after")
    def _bounded(self) -> "DedupeJobRequest":
        if sum(i.size for i in self.items if isinstance(i, ChunksItem)) > MAX_PAIRS_TOTAL:
            raise ValueError(f"At most {MAX_PAIRS_TOTAL} chunk pairs per job.")
        return self


@dataclass
class ItemOutcome:
    """What one item really did: the documents and chunks that are gone now."""

    removed_doc_ids: list[str] = field(default_factory=list)
    removed_chunk_ids: list[str] = field(default_factory=list)


class ItemFailed(Exception):
    """An expected failure of one item; its message is shown to the owner as it is."""


class JobBusy(Exception):
    def __init__(self, job_id: str) -> None:
        super().__init__(f"A duplicates job is already running (id {job_id}).")
        self.job_id = job_id


@dataclass
class DedupeJob:
    id: str
    items: list[Any]
    total: int
    state: JobState = "queued"
    done: int = 0
    failed: int = 0
    failures: list[dict[str, Any]] = field(default_factory=list)
    removed_doc_ids: list[str] = field(default_factory=list)
    removed_chunk_ids: list[str] = field(default_factory=list)
    created_at: str = field(default_factory=now_ms)
    finished_at: str | None = None

    def view(self) -> dict[str, Any]:
        return {"id": self.id, "state": self.state, "total": self.total, "done": self.done, "failed": self.failed,
                "left": self.total - self.done - self.failed, "failures": [dict(f) for f in self.failures],
                "removed_doc_ids": list(self.removed_doc_ids), "removed_chunk_ids": list(self.removed_chunk_ids),
                "created_at": self.created_at, "finished_at": self.finished_at}


class DedupeJobs:
    def __init__(self) -> None:
        self._jobs: dict[str, DedupeJob] = {}  # creation order; one job at a time, so also finishing order
        self._lock = threading.Lock()

    def submit(self, items: list[Any], execute: Callable[[Any], ItemOutcome]) -> dict[str, Any]:
        """Accept a job and start its worker; raises JobBusy while another job is queued or running."""
        job = DedupeJob(uuid4().hex[:12], list(items), sum(i.size for i in items))
        with self._lock:
            for other in self._jobs.values():
                if other.state in ("queued", "running"):
                    raise JobBusy(other.id)
            self._jobs[job.id] = job
            view = job.view()
        threading.Thread(target=self._work, args=(job, execute), daemon=True, name="dedupe-job").start()
        return view

    def get(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            job = self._jobs.get(job_id)
            return None if job is None else job.view()

    def active(self) -> dict[str, Any] | None:
        with self._lock:
            for job in self._jobs.values():
                if job.state in ("queued", "running"):
                    return job.view()
        return None

    def _work(self, job: DedupeJob, execute: Callable[[Any], ItemOutcome]) -> None:
        try:
            with self._lock:
                job.state = "running"
            for item in job.items:
                try:
                    outcome = execute(item)
                except Exception as exc:  # noqa: BLE001  one failing item must never stop the rest
                    self._record_failure(job, item, exc)
                else:
                    with self._lock:
                        job.done += item.size
                        job.removed_doc_ids.extend(outcome.removed_doc_ids)
                        job.removed_chunk_ids.extend(outcome.removed_chunk_ids)
        finally:
            self._finish(job)

    def _record_failure(self, job: DedupeJob, item: Any, exc: Exception) -> None:
        if isinstance(exc, ItemFailed):
            message = str(exc)
        else:
            log_event(get_logger("ingest"), "ERROR", "dedupe job item crashed", job_id=job.id,
                      error=f"{type(exc).__name__}: {exc}")
            message = f"Unexpected error ({type(exc).__name__}); see the backend log."
        with self._lock:
            job.failed += item.size
            job.failures.append({"label": item.label, "message": message, "count": item.size})

    def _finish(self, job: DedupeJob) -> None:
        with self._lock:
            left = job.total - job.done - job.failed
            if left > 0:  # the worker was cut short: say so instead of leaving items unaccounted for
                job.failed += left
                job.failures.append({"label": "Remaining items", "message": "The job stopped unexpectedly.", "count": left})
            job.state = "done" if job.failed == 0 else "done_with_failures"
            job.finished_at = now_ms()
            job.items = []
            finished = [k for k, j in self._jobs.items() if j.state in ("done", "done_with_failures")]
            for k in finished[:-KEEP_FINISHED]:
                del self._jobs[k]
