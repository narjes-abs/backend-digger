"""Ingest events, exactly as in docs/contract.md ("How the add-data panel shows progress"). Change only by adding."""

from typing import Literal

from pydantic import BaseModel

IngestStage = Literal["received", "loading", "chunking", "embedding", "writing_vectors", "saving"]
StageStatus = Literal["waiting", "running", "done", "failed"]


class IngestProgress(BaseModel):
    file: str
    stage: IngestStage
    status: StageStatus
    done: int = 0
    total: int = 0
    message: str = ""


class IngestError(BaseModel):
    file: str
    code: str
    message: str


class IngestDone(BaseModel):
    files: int
    chunks: int
    failed: int


class IngestEvent(BaseModel):
    """Envelope: type + data, so a run can be streamed or stored as one list."""

    type: Literal["ingest_progress", "ingest_error", "ingest_done"]
    data: IngestProgress | IngestError | IngestDone
