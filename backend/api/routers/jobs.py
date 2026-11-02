"""Poll a background job (progress and result). No logic lives here."""

from fastapi import APIRouter, HTTPException, Request

router = APIRouter(tags=["jobs"])


@router.get("/jobs/{job_id}")
def get_job(job_id: str, request: Request):
    job = request.app.state.jobs.get(job_id)
    if job is None:
        raise HTTPException(404, "Job not found")  # unknown, finished long ago, or the backend restarted
    return job.public()
