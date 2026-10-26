"""Reciprocal rank fusion (pure function).

Own code instead of langchain's EnsembleRetriever: that class merges Documents by text and returns only the merged
list, but the report needs each hit's rank per mode (its contribution) and works on ids we already hold.
"""

from collections.abc import Mapping, Sequence


def reciprocal_rank_fusion(
    ranked_lists: Mapping[str, Sequence[str]],
    weights: Mapping[str, float] | None = None,
    k: int = 60,
) -> list[tuple[str, float, dict[str, int]]]:
    """Fuse ranked id lists (best first). Returns (id, score, {list name: 1-based rank}), best first.

    score = sum over lists of weight / (k + rank). Weights default to 1. Ties keep first-seen order (list order,
    then position), so the result is deterministic. Duplicate ids inside one list count once (best rank).
    """
    scores: dict[str, float] = {}
    ranks: dict[str, dict[str, int]] = {}
    for name, ids in ranked_lists.items():
        w = 1.0 if weights is None else weights.get(name, 1.0)
        for pos, id_ in enumerate(ids, start=1):
            if name in ranks.get(id_, {}):
                continue
            scores[id_] = scores.get(id_, 0.0) + w / (k + pos)
            ranks.setdefault(id_, {})[name] = pos
    order = sorted(scores, key=lambda i: -scores[i])  # stable: ties keep insertion order
    return [(i, scores[i], ranks[i]) for i in order]
