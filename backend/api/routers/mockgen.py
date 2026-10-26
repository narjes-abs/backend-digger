"""Feed mock endpoints: generate a messy mock documentation corpus and serve its files. No logic lives here."""

import re
import subprocess
import sys

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from core.config import get_settings
from mockgen import FOLDER_RE, generate

router = APIRouter(prefix="/ingest/mock", tags=["ingest"])

_NAME_BAD = re.compile(r"[\x00-\x1f\x7f/\\]")


class MockRequest(BaseModel):
    buggy_chance: float = Field(ge=0, le=100)  # percent chance for each defect case


@router.post("")
def make_mock(body: MockRequest, request: Request):
    """Generate a corpus (1-3 minutes: one LLM call per team) into data/mock/<timestamp>/."""
    llm = getattr(request.app.state, "mock_llm", None)  # tests inject a fake
    try:
        m = generate(body.buggy_chance, llm=llm)
    except RuntimeError as exc:
        raise HTTPException(502, f"Mock generation failed: {exc}") from exc
    return {
        "folder": f"{get_settings().data_dir.name}/mock/{m['run']}",
        "prompt": m["prompt"],
        "files": [{"name": f["name"], "kind": f["kind"], "supported": f["supported"]} for f in m["files"]],
        "expected": "EXPECTED.txt",
        "counts": m["counts"],
    }


class OpenRequest(BaseModel):
    folder: str = Field(min_length=1, max_length=32)  # the timestamp, as in the file endpoint


def _open_in_file_manager(path) -> None:
    """Show a folder in the OS file manager (the dev console runs on the same machine as the backend)."""
    if sys.platform == "darwin":
        cmd = ["open", str(path)]
    elif sys.platform == "win32":
        cmd = ["explorer", str(path)]
    else:
        cmd = ["xdg-open", str(path)]
    subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)  # noqa: S603 - fixed command, validated path


@router.post("/open")
def open_mock_folder(body: OpenRequest, request: Request):
    """Open one generated folder (data/mock/<timestamp>) in the file manager. Never ingests anything."""
    if not FOLDER_RE.fullmatch(body.folder):
        raise HTTPException(422, "Invalid folder.")
    target = (get_settings().data_dir / "mock" / body.folder).resolve()
    if not target.is_dir():
        raise HTTPException(404, "Folder not found")
    opener = getattr(request.app.state, "folder_opener", _open_in_file_manager)  # tests inject a fake
    try:
        opener(target)
    except OSError:
        return {"opened": False}
    return {"opened": True}


@router.get("/file")
def mock_file(folder: str = Query(min_length=1, max_length=32), name: str = Query(min_length=1, max_length=255)):
    """Raw bytes of one generated file. `folder` is the timestamp; `name` a plain file name inside it."""
    if not FOLDER_RE.fullmatch(folder):
        raise HTTPException(422, "Invalid folder.")
    if _NAME_BAD.search(name) or name in (".", "..") or name != name.strip():
        raise HTTPException(422, "Invalid file name.")
    root = (get_settings().data_dir / "mock" / folder).resolve()
    target = (root / name).resolve()
    if target.parent != root or not target.is_file():
        raise HTTPException(404, "File not found")
    return FileResponse(target, media_type="application/octet-stream", headers={"X-Content-Type-Options": "nosniff"})
