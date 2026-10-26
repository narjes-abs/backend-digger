"""Vector map endpoints: 2D projection of all chunks, query placement with top-k, one chunk's full text."""

from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from core.retrieval import SearchMode, search
from core.retrieval.projection import get_projector

router = APIRouter(prefix="/vectors", tags=["vectors"])


class VectorQuery(BaseModel):
    query: str = Field(min_length=1, max_length=500)
    mode: SearchMode | None = None
    k: int | None = Field(default=None, ge=1, le=50)


@router.get("/map")
def vectors_map(request: Request) -> dict[str, Any]:
    return get_projector(request.app.state.stores.vector).get().public()


@router.post("/query")
def vectors_query(body: VectorQuery, request: Request) -> dict[str, Any]:
    stores = request.app.state.stores
    projector = get_projector(stores.vector)
    x, y = projector.project_query(body.query)
    mode = body.mode.value if body.mode else None
    report = search(body.query, [mode] if mode else None, body.k, stores=stores)
    used = report.modes[0]
    return {
        "query": body.query, "x": round(x, 5), "y": round(y, 5), "mode": used,
        "top": [{"id": h.id, "score": h.score, "rank": h.rank} for h in report.hits[used]],
    }


@router.get("/chunk")
def vectors_chunk(request: Request, id: str = Query(min_length=1, max_length=500)) -> dict[str, Any]:
    found = request.app.state.stores.vector.get([id])
    if not found:
        raise HTTPException(404, "Chunk not found")
    _, doc = found[0]
    return {"id": id, "text": doc.page_content, "metadata": doc.metadata}
