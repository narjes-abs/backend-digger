"""Remove or merge near-identical chunks of different documents, without re-embedding (no paid calls).

A pair is (keep, drop), two chunk ids whose cosine is >= DUP_THRESHOLD.
  remove: the drop chunk is deleted, the keep chunk stays as it is.
  merge:  the keep chunk gets both texts (keep text, blank line, drop text) and the mean of both unit vectors,
          then the drop chunk is deleted.
A pair is skipped when a chunk is gone (an earlier pair of the same call took it), when the ids are equal, or when
the cosine of the two stored vectors is below the threshold (a keep chunk that earlier merges of the call changed still counts with its stored vector). Original files on disk are never touched, so re-indexing restores a chunk.

Write order (a crash leaves extra copies, never a missing one; running it again finishes): changed keep chunks are
written to the vector and keyword stores, the drop chunks are deleted from both, then the documents' chunk counts follow.
"""

from collections import Counter
from collections.abc import Sequence
from typing import Any

import numpy as np
from langchain_core.documents import Document

from core.retrieval.projection import DUP_THRESHOLD, _unit

ACTIONS = ("remove", "merge")
_FETCH = 500


class DedupeError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def _load(ids: Sequence[str], vector: Any) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    unique = list(dict.fromkeys(ids))
    for start in range(0, len(unique), _FETCH):
        res = vector.chunks_by_ids(unique[start : start + _FETCH])
        for i, text, meta, vec in zip(res["ids"], res["documents"], res["metadatas"], res["embeddings"]):
            out[i] = {"text": text or "", "meta": dict(meta or {}), "vec": np.asarray(vec, dtype=np.float64), "vec0": np.asarray(vec, dtype=np.float64), "changed": False}
    return out


def dedupe_chunks(action: str, pairs: Sequence[tuple[str, str]], records: Any, vector: Any, keyword: Any,
                  dry_run: bool = True, threshold: float = DUP_THRESHOLD) -> dict[str, Any]:
    """Plan (dry_run) or apply `action` on `pairs` of (keep_id, drop_id). Returns the counts and, after a real run,
    `removed_ids`: the drop chunks that were deleted (empty on a dry run)."""
    if action not in ACTIONS:
        raise DedupeError("bad_action", "Action must be remove or merge.")
    rows = _load([i for p in pairs for i in p], vector)
    gone: set[str] = set()
    done: list[tuple[str, str]] = []
    for keep, drop in pairs:
        if keep == drop or keep in gone or drop in gone or keep not in rows or drop not in rows:
            continue
        k, d = rows[keep], rows[drop]
        # judged on the vectors as stored, not on a keep chunk that earlier merges of this call already moved: the map listed
        # every pair against the stored vectors, so a second close copy of the same keep must not fall out of the batch
        if float(_unit(k["vec0"][None, :])[0] @ _unit(d["vec0"][None, :])[0]) < threshold:
            continue
        if action == "merge":
            k["text"] = f"{k['text']}\n\n{d['text']}"
            mean = _unit(k["vec"][None, :])[0] + _unit(d["vec"][None, :])[0]
            k["vec"] = _unit(mean[None, :])[0]
            k["changed"] = True
        gone.add(drop)
        done.append((keep, drop))
    per_doc = Counter(str(rows[drop]["meta"].get("doc_id")) for _, drop in done)
    counts = {"action": action, "chunks_removed": len(done), "chunks_merged": len(done) if action == "merge" else 0,
              "skipped": len(pairs) - len(done), "documents_changed": len(per_doc)}
    if dry_run or not done:
        return {"dry_run": dry_run, **counts, "removed_ids": []}
    changed = [i for i in dict.fromkeys(k for k, _ in done) if rows[i]["changed"]]
    if changed:
        docs = [Document(page_content=rows[i]["text"], metadata=rows[i]["meta"]) for i in changed]
        vector.upsert_with_vectors(docs, changed, [[float(x) for x in rows[i]["vec"]] for i in changed])
        keyword.upsert(changed, [rows[i]["text"] for i in changed], [rows[i]["meta"] for i in changed])
    drops = [drop for _, drop in done]
    vector.delete(drops)
    keyword.delete_ids(drops)
    for doc_id, n in per_doc.items():
        doc = records.get("documents", doc_id)
        if doc is not None:
            records.update("documents", doc_id, {"chunks": max(0, int(doc.get("chunks") or 0) - n)})
    return {"dry_run": False, **counts, "removed_ids": drops}
