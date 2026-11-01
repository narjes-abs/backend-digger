"""Merge two near-identical documents: keep K, drop D, without re-embedding (no paid calls).

A chunk of D whose cosine to some chunk of K is >= DUP_THRESHOLD is dropped; D's other (unique) chunks move to K:
same vector and text, new id `K:<n>` (n continues K's numbering), metadata doc_id / source / chunk_index follow K.
The keyword rows and the document records are updated to match. Original files on disk are never touched, so
re-indexing D restores it.

Write order (a crash at any step leaves D still present and is repaired by running the merge again):
  1. add the moved chunks to the vector store under K, then to the keyword index
  2. set K's chunk count from the store
  3. delete D's vectors, D's keyword rows, D's record (the record is marked failed first, like a plain remove)
A second run finds the copies already in K, counts them as duplicates, moves nothing and finishes step 3.
"""

from dataclasses import dataclass
from typing import Any, Protocol

import numpy as np
from langchain_core.documents import Document

from core.retrieval.projection import DUP_THRESHOLD, _unit


class MergeError(Exception):
    """The merge cannot run; `code` is a short machine word the API maps to a status."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class _Vector(Protocol):
    def chunks_of(self, doc_id: str) -> dict[str, Any]: ...
    def upsert_with_vectors(self, docs: Any, ids: Any, vectors: Any) -> None: ...
    def delete_where(self, where: dict[str, Any]) -> None: ...


@dataclass
class MergePlan:
    keep_id: str
    drop_id: str
    keep_name: str
    drop_name: str
    moved: list[int]  # row positions in D's chunk list that move to K
    dropped: list[int]  # row positions that are duplicates of a K chunk
    drop_total: int
    keep_total: int

    def counts(self) -> dict[str, Any]:
        return {"chunks_moved": len(self.moved), "chunks_dropped": len(self.dropped), "document_removed": True,
                "keep": {"id": self.keep_id, "name": self.keep_name, "chunks_before": self.keep_total,
                         "chunks_after": self.keep_total + len(self.moved)},
                "drop": {"id": self.drop_id, "name": self.drop_name, "chunks": self.drop_total}}


def _chunk_index(meta: dict[str, Any] | None) -> int:
    try:
        return int((meta or {}).get("chunk_index"))
    except (TypeError, ValueError):
        return -1


def plan_merge(keep_id: str, drop_id: str, records: Any, vector: _Vector, threshold: float = DUP_THRESHOLD) -> tuple[MergePlan, dict[str, Any], dict[str, Any]]:
    """Read-only: which chunks of D move and which are dropped. Returns the plan and both chunk snapshots."""
    if keep_id == drop_id:
        raise MergeError("same_document", "Pick two different documents.")
    keep, drop = records.get("documents", keep_id), records.get("documents", drop_id)
    if keep is None or drop is None:
        raise MergeError("not_found", "Document not found")
    k, d = vector.chunks_of(keep_id), vector.chunks_of(drop_id)
    n_k, n_d = len(k["ids"]), len(d["ids"])
    if n_d and n_k:
        sims = _unit(np.asarray(d["embeddings"], dtype=np.float64)) @ _unit(np.asarray(k["embeddings"], dtype=np.float64)).T
        is_dup = sims.max(axis=1) >= threshold
    else:
        is_dup = np.zeros(n_d, dtype=bool)
    dropped = [i for i in range(n_d) if is_dup[i]]
    moved = [i for i in range(n_d) if not is_dup[i]]
    plan = MergePlan(keep_id, drop_id, keep["source"], drop["source"], moved, dropped, n_d, n_k)
    return plan, k, d


def merge_documents(plan: MergePlan, keep_chunks: dict[str, Any], drop_chunks: dict[str, Any],
                    records: Any, vector: _Vector, keyword: Any) -> dict[str, Any]:
    """Apply a plan from `plan_merge` (the caller holds the document locks). Returns the plan counts."""
    next_index = max([_chunk_index(m) for m in keep_chunks["metadatas"]] + [-1]) + 1
    docs, ids, vectors = [], [], []
    for pos in plan.moved:
        meta = {**(drop_chunks["metadatas"][pos] or {}), "doc_id": plan.keep_id, "source": plan.keep_name, "chunk_index": next_index}
        docs.append(Document(page_content=drop_chunks["documents"][pos] or "", metadata=meta))
        ids.append(f"{plan.keep_id}:{next_index}")
        vectors.append([float(x) for x in drop_chunks["embeddings"][pos]])
        next_index += 1
    if docs:
        vector.upsert_with_vectors(docs, ids, vectors)
        keyword.upsert(ids, [d.page_content for d in docs], [d.metadata for d in docs])
    records.update("documents", plan.keep_id, {"chunks": plan.keep_total + len(docs)})
    records.update("documents", plan.drop_id, {"status": "failed", "error_code": "delete_incomplete"})
    vector.delete_where({"doc_id": plan.drop_id})
    keyword.delete_where(doc_id=plan.drop_id)
    records.delete("documents", plan.drop_id)
    return plan.counts()
