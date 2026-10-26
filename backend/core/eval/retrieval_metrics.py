"""Retrieval metrics (pure): hit@k, recall@k, MRR against `expected_apis` and `expected_sources`.

A retrieved chunk is relevant to an expected API when the API equals its metadata `api_key` or is listed in its
`apis_mentioned` (comma-separated); it is relevant to an expected source when its `source` file name equals it.
"""

from collections.abc import Mapping, Sequence
from typing import Any

Chunk = Mapping[str, Any] | str | None  # a chunk's metadata, or just its api_key


def retrieved_api_keys(api_keys: Sequence[str | None]) -> list[str]:
    """Ranked api_keys of the retrieved chunks (missing ones skipped, duplicates collapsed, order kept)."""
    return list(dict.fromkeys(a for a in api_keys if a))


def _apis_of(chunk: Chunk) -> set[str]:
    if not chunk:
        return set()
    if isinstance(chunk, str):
        return {chunk}
    apis = {a.strip() for a in str(chunk.get("apis_mentioned") or "").split(",") if a.strip()}
    if chunk.get("api_key"):
        apis.add(str(chunk["api_key"]))
    return apis


def retrieval_metrics(chunks: Sequence[Chunk], expected_apis: Sequence[str],
                      expected_sources: Sequence[str] = ()) -> dict[str, float | None]:
    """hit_at_k: any expected item matched by a chunk; recall_at_k: share of expected items (APIs + sources) found;
    mrr: 1 / rank of the first relevant chunk (0 when none). All None when nothing is expected."""
    exp_apis, exp_src = set(expected_apis), set(expected_sources)
    total = len(exp_apis) + len(exp_src)
    if not total:
        return {"hit_at_k": None, "recall_at_k": None, "mrr": None}
    found_apis: set[str] = set()
    found_src: set[str] = set()
    rr = 0.0
    for rank, chunk in enumerate(chunks, start=1):
        hit_apis = _apis_of(chunk) & exp_apis
        src = chunk.get("source") if isinstance(chunk, Mapping) else None
        hit_src = {src} & exp_src if src else set()
        if (hit_apis or hit_src) and not rr:
            rr = 1.0 / rank
        found_apis |= hit_apis
        found_src |= hit_src
    found = len(found_apis) + len(found_src)
    return {"hit_at_k": 1.0 if found else 0.0, "recall_at_k": found / total, "mrr": rr}
