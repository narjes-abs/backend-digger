"""search(): run the requested modes and return one SearchReport (hits per mode, fused list, overlap, timings)."""

import time
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, Field

from core.config import Settings
from core.logs import get_logger
from core.logs.run_context import clean_name, submit_in_context
from core.profiles import resolve_settings
from core.retrieval.fusion import reciprocal_rank_fusion
from core.retrieval.keyword import keyword_search
from core.retrieval.modes import SearchMode, default_mode, enabled_modes
from core.retrieval.semantic import RawHit, semantic_search
from core.storage import ChromaVectorStore, SQLiteKeywordStore

ALLOWED_FILTERS = ("method", "path", "team", "status", "platforms", "type", "source")
SNIPPET_CHARS = 300
RRF_K = 60


@dataclass
class Stores:
    vector: ChromaVectorStore
    keyword: SQLiteKeywordStore


class Hit(BaseModel):
    id: str
    source: str = ""
    location: str = ""
    snippet: str
    metadata: dict[str, Any] = Field(default_factory=dict)
    raw_score: float  # semantic: Chroma distance (squared L2, lower = closer); keyword: -bm25; hybrid: RRF sum
    score: float  # 0-1, absolute: semantic cosine; keyword raw / best raw; hybrid RRF / max possible RRF
    rank: int  # 1-based
    contributions: dict[str, int] = Field(default_factory=dict)  # hybrid only: rank in each mode that found it
    weak: bool = False  # semantic only: cosine below MIN_SIMILARITY (kept in the list, ignored by hybrid)
    exact_match: bool = False  # keyword/hybrid: metadata api_key/path equals the API named in the query


class Summary(BaseModel):
    hits_per_mode: dict[str, int]
    overlap_count: int
    fastest_mode: str | None
    top_source_per_mode: dict[str, str | None]
    no_good_match: bool = False  # no mode has a non-weak hit


class SearchReport(BaseModel):
    query: str
    modes: list[str]
    k: int
    filters: dict[str, Any] = Field(default_factory=dict)
    hits: dict[str, list[Hit]]  # per requested mode; hybrid = the fused list
    overlap: list[str]  # ids found by both semantic and keyword
    ms: dict[str, float]
    summary: Summary


def _hit(raw: RawHit, score: float, rank: int, raw_score: float | None = None, **extra: Any) -> Hit:
    id_, text, meta, rs = raw
    return Hit(
        id=id_, source=str(meta.get("source", "")), location=str(meta.get("location", "")),
        snippet=text[:SNIPPET_CHARS], metadata=meta, raw_score=rs if raw_score is None else raw_score,
        score=score, rank=rank, **extra,
    )


def cosine_from_distance(distance: float) -> float:
    """Chroma's default L2 space returns the SQUARED L2 distance; for unit vectors cos = 1 - d / 2 (verified on the
    real index against numpy cosine). Clamped to 0-1."""
    return max(0.0, min(1.0, 1.0 - distance / 2.0))


def _semantic_hits(raws: list[RawHit], min_similarity: float) -> list[Hit]:
    out = []
    for i, r in enumerate(raws, start=1):
        sim = cosine_from_distance(r[3])
        out.append(_hit(r, sim, i, weak=sim < min_similarity))
    return out


def _keyword_hits(raws: list[RawHit], exact: set[str]) -> list[Hit]:
    best = max((r[3] for r in raws), default=0.0)
    return [_hit(r, (r[3] / best if best > 0 else 1.0), i, exact_match=r[0] in exact) for i, r in enumerate(raws, start=1)]


def _fuse(raw_lists: dict[str, list[RawHit]], exact: set[str], weight: float, k: int) -> list[Hit]:
    by_id: dict[str, RawHit] = {}
    for raws in raw_lists.values():
        for r in raws:
            by_id.setdefault(r[0], r)
    weights = {"semantic": weight, "keyword": 1.0 - weight}
    fused = reciprocal_rank_fusion({m: [r[0] for r in raws] for m, raws in raw_lists.items()}, weights=weights, k=RRF_K)
    fused.sort(key=lambda f: f[0] not in exact)  # stable: exact API matches first
    fused = fused[:k]
    max_rrf = sum(weights[m] for m in raw_lists) / (RRF_K + 1)  # best possible: rank 1 in every mode
    return [
        _hit(by_id[id_], min(1.0, raw / max_rrf) if max_rrf else 0.0, i, raw_score=raw, contributions=ranks,
             exact_match=id_ in exact)
        for i, (id_, raw, ranks) in enumerate(fused, start=1)
    ]


def _default_stores() -> Stores:
    from core.ingest.embedder import make_embeddings

    return Stores(ChromaVectorStore(make_embeddings()), SQLiteKeywordStore())


def search(
    query: str,
    modes: Sequence[SearchMode | str] | None = None,
    k: int | None = None,
    filters: dict[str, Any] | None = None,
    stores: Stores | None = None,
    settings: Settings | None = None,
    profile_id: str | None = None,
) -> SearchReport:
    """Run the requested modes (default: the default mode). Hybrid runs semantic + keyword in parallel threads and
    fuses them; when semantic/keyword are also requested their lists are reused, not searched twice.
    Without `settings` the profile `profile_id` (default: the active one) is applied over the env settings.
    Raises ValueError for an unknown or disabled mode, a bad filter key, or an empty query."""
    settings = settings or resolve_settings(profile_id)
    if not query.strip():
        raise ValueError("query must not be empty")
    allowed = enabled_modes(settings)
    requested = [SearchMode(m) for m in (modes or [default_mode(settings)])]
    requested = list(dict.fromkeys(requested))
    off = [m.value for m in requested if m not in allowed]
    if off:
        raise ValueError(f"mode(s) not enabled: {', '.join(off)}")
    filters = {k_: v for k_, v in (filters or {}).items() if v is not None}
    bad = [f for f in filters if f not in ALLOWED_FILTERS]
    if bad:
        raise ValueError(f"unknown filter(s): {', '.join(bad)}; allowed: {', '.join(ALLOWED_FILTERS)}")
    k = k or settings.retrieval_k
    stores = stores or _default_stores()

    need = {m for m in requested if m != SearchMode.HYBRID}
    if SearchMode.HYBRID in requested:
        need |= {SearchMode.SEMANTIC, SearchMode.KEYWORD}
    runners = {
        SearchMode.SEMANTIC: lambda: semantic_search(stores.vector, query, k, filters),
        SearchMode.KEYWORD: lambda: keyword_search(stores.keyword, query, k, filters),
    }

    def timed(mode: SearchMode) -> tuple[Any, float]:
        t0 = time.perf_counter()
        out = runners[mode]()
        return out, (time.perf_counter() - t0) * 1000

    t_start = time.perf_counter()
    with ThreadPoolExecutor(max_workers=len(need) or 1) as pool:
        futures = {m: submit_in_context(pool, timed, m) for m in sorted(need)}
        results = {m: f.result() for m, f in futures.items()}
    wall_ms = (time.perf_counter() - t_start) * 1000
    raw: dict[str, list[RawHit]] = {}
    exact: set[str] = set()
    for m, (out, _) in results.items():
        if m == SearchMode.KEYWORD:
            raw["keyword"], exact = out
        else:
            raw["semantic"] = out
    sim = {r[0]: cosine_from_distance(r[3]) for r in raw.get("semantic", [])}
    strong_sem = [r for r in raw.get("semantic", []) if sim[r[0]] >= settings.min_similarity]
    ms = {m.value: round(r[1], 2) for m, r in results.items() if m in requested}

    hits: dict[str, list[Hit]] = {}
    for m in requested:
        if m == SearchMode.SEMANTIC:
            hits["semantic"] = _semantic_hits(raw["semantic"], settings.min_similarity)
        elif m == SearchMode.KEYWORD:
            hits["keyword"] = _keyword_hits(raw["keyword"], exact)
    if SearchMode.HYBRID in requested:
        t0 = time.perf_counter()
        hits["hybrid"] = _fuse({"semantic": strong_sem, "keyword": raw["keyword"]}, exact, settings.fusion_weight, k)
        ms["hybrid"] = round(wall_ms + (time.perf_counter() - t0) * 1000, 2)
    hits = {m.value: hits[m.value] for m in requested}

    overlap = []
    if "semantic" in raw and "keyword" in raw:
        kw_ids = {r[0] for r in raw["keyword"]}
        overlap = [r[0] for r in strong_sem if r[0] in kw_ids]
    summary = Summary(
        hits_per_mode={m: len(h) for m, h in hits.items()},
        overlap_count=len(overlap),
        fastest_mode=min(ms, key=lambda m: ms[m]) if ms else None,
        top_source_per_mode={m: (h[0].source if h else None) for m, h in hits.items()},
        no_good_match=not any(not x.weak for h in hits.values() for x in h),
    )
    report = SearchReport(query=query, modes=[m.value for m in requested], k=k, filters=filters, hits=hits,
                          overlap=overlap, ms=ms, summary=summary)
    get_logger("retrieval").info(
        "search q=%r modes=%s hits=%s overlap=%d ms=%s",
        clean_name(query), ",".join(report.modes), summary.hits_per_mode, len(overlap), ms,
    )
    return report
