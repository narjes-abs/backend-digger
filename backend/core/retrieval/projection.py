"""2D map of all chunk vectors: PCA in numpy, a cache keyed by (vector count, last indexed time), query placement
on the same axes, near-duplicate pairs (cosine >= DUP_THRESHOLD) and nearest-neighbour links.

Distances on the map are only a rough picture: two axes keep `explained` of the variance, the rest is dropped."""

import threading
import weakref
from dataclasses import dataclass, field
from typing import Any

import numpy as np

from core.storage import ChromaVectorStore

DUP_THRESHOLD = 0.97
DUP_MAX_PER_CHUNK = 5  # templated chunks (hundreds alike) would otherwise give a quadratic list
NEIGHBOUR_K = 4
NEIGHBOUR_FLOOR = 0.55  # measured on the real stores: top-4 cosines have median ~0.6; 0.55 gives 4.5-5 links per node
SNIPPET_CHARS = 160
META_FIELDS = ("source", "type", "team", "status", "api_key", "indexed_at")
_BLOCK = 1024


def _unit(m: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(m, axis=-1, keepdims=True)
    return m / np.where(norms == 0, 1.0, norms)


def duplicate_pairs(vectors: np.ndarray, threshold: float = DUP_THRESHOLD, max_per_chunk: int = DUP_MAX_PER_CHUNK) -> list[tuple[int, int, float]]:
    """Index pairs (i < j) whose cosine similarity is >= threshold, highest first. Works in row blocks.

    At most `max_per_chunk` pairs are kept for a chunk, the most similar first. A pair is dropped only when both of
    its chunks are full, so a chunk that has a near-duplicate always appears in at least one pair.
    """
    n = len(vectors)
    if n < 2:
        return []
    u = _unit(np.asarray(vectors, dtype=np.float64))
    found: list[tuple[int, int, float]] = []
    for start in range(0, n, _BLOCK):
        sims = u[start : start + _BLOCK] @ u.T
        for r in range(len(sims)):
            i = start + r
            cols = np.nonzero(sims[r, i + 1 :] >= threshold)[0] + i + 1
            if len(cols) > max_per_chunk:  # only the best few of this row can survive the cap below
                cols = cols[np.argsort(-sims[r, cols])[:max_per_chunk]]
            found.extend((i, int(c), float(sims[r, c])) for c in cols)
    found.sort(key=lambda t: (-t[2], t[0], t[1]))
    used = np.zeros(n, dtype=np.int64)
    out: list[tuple[int, int, float]] = []
    for i, j, c in found:
        if used[i] < max_per_chunk or used[j] < max_per_chunk:
            used[i] += 1
            used[j] += 1
            out.append((i, j, c))
    return out


def neighbour_pairs(vectors: np.ndarray, k: int = NEIGHBOUR_K, floor: float = NEIGHBOUR_FLOOR) -> list[tuple[int, int, float]]:
    """Index pairs (i < j): each row's top-k most similar other rows by cosine, kept when cosine >= floor.
    A pair found from either side counts once. Highest first. Works in row blocks (no n x n matrix)."""
    n = len(vectors)
    k = min(k, n - 1)
    if n < 2 or k < 1:
        return []
    u = _unit(np.asarray(vectors, dtype=np.float64))
    found: dict[tuple[int, int], float] = {}
    for start in range(0, n, _BLOCK):
        sims = u[start : start + _BLOCK] @ u.T
        rows = np.arange(len(sims))
        sims[rows, start + rows] = -np.inf  # a row is not its own neighbour
        top = np.argpartition(-sims, k - 1, axis=1)[:, :k] if k < n else np.argsort(-sims, axis=1)[:, :k]
        for r in range(len(sims)):
            i = start + r
            for c in top[r].tolist():
                cos = float(sims[r, c])
                if cos >= floor:
                    found[(min(i, c), max(i, c))] = cos
    out = [(i, j, c) for (i, j), c in found.items()]
    out.sort(key=lambda t: (-t[2], t[0], t[1]))
    return out


def fit_pca(vectors: np.ndarray) -> dict[str, Any]:
    """PCA on unit vectors. Returns mean, 2 components (2 x d), scale (max |coordinate|, so the map fits -1..1),
    the 2D coordinates and the share of variance the two axes explain (0-1)."""
    u = _unit(np.asarray(vectors, dtype=np.float64))
    n, d = u.shape
    mean = u.mean(axis=0)
    centred = u - mean
    comps = np.zeros((2, d))
    explained = 0.0
    if n >= 2:
        _, s, vt = np.linalg.svd(centred, full_matrices=False)
        k = min(2, len(s))
        comps[:k] = vt[:k]
        total = float((s**2).sum())
        explained = float((s[:k] ** 2).sum() / total) if total > 0 else 0.0
    xy = centred @ comps.T
    scale = float(np.abs(xy).max()) or 1.0
    return {"mean": mean, "comps": comps, "scale": scale, "xy": xy / scale, "explained": explained}


@dataclass
class Projection:
    ids: list[str]
    points: list[dict[str, Any]]
    duplicates: list[dict[str, Any]]
    neighbours: list[dict[str, Any]]
    explained: float
    mean: np.ndarray
    comps: np.ndarray
    scale: float

    def place(self, vector: Any) -> tuple[float, float]:
        q = _unit(np.asarray(vector, dtype=np.float64))
        x, y = (q - self.mean) @ self.comps.T / self.scale
        return float(x), float(y)

    def public(self) -> dict[str, Any]:
        return {"points": self.points, "duplicates": self.duplicates, "neighbours": self.neighbours,
                "explained": round(self.explained, 4)}


def _snippet(text: str) -> str:
    t = " ".join((text or "").split())
    return t if len(t) <= SNIPPET_CHARS else t[: SNIPPET_CHARS - 1].rstrip() + "…"


def build_projection(ids: list[str], vectors: np.ndarray, documents: list[str], metadatas: list[dict[str, Any]]) -> Projection:
    if len(ids) == 0:
        return Projection([], [], [], [], 0.0, np.zeros(0), np.zeros((2, 0)), 1.0)
    fit = fit_pca(vectors)
    points = []
    for i, id_ in enumerate(ids):
        meta = metadatas[i] or {}
        points.append({
            "id": id_, "x": round(float(fit["xy"][i, 0]), 5), "y": round(float(fit["xy"][i, 1]), 5),
            **{f: (str(meta[f]) if meta.get(f) not in (None, "") else None) for f in META_FIELDS},
            "chunk_index": meta["chunk_index"] if isinstance(meta.get("chunk_index"), int) and not isinstance(meta.get("chunk_index"), bool) else None,
            "snippet": _snippet(documents[i]),
        })
    dups = [{"a": ids[i], "b": ids[j], "cosine": round(c, 4)} for i, j, c in duplicate_pairs(vectors)]
    nbrs = [{"a": ids[i], "b": ids[j], "cosine": round(c, 4)} for i, j, c in neighbour_pairs(vectors)[: 6 * len(ids)]]
    return Projection(list(ids), points, dups, nbrs, fit["explained"], fit["mean"], fit["comps"], fit["scale"])


@dataclass
class VectorProjector:
    """Builds the projection of one vector store and reuses it while (count, newest indexed_at) is unchanged."""

    store: ChromaVectorStore
    _key: tuple[int, str] | None = field(default=None, init=False)
    _projection: Projection | None = field(default=None, init=False)
    _lock: threading.Lock = field(default_factory=threading.Lock, init=False)  # guards the cache fields only
    _build_lock: threading.Lock = field(default_factory=threading.Lock, init=False)  # one rebuild at a time

    def get(self) -> Projection:
        """The projection for the store as it is now. The cheap freshness check and the cache swap hold the lock; the
        snapshot, SVD and duplicate scan do not, so callers are not blocked by them. While one caller rebuilds, others
        get the previous projection (or wait for the first one)."""
        light = self.store.snapshot(with_vectors=False)
        key = (len(light["ids"]), max((str((m or {}).get("indexed_at", "")) for m in light["metadatas"]), default=""))
        with self._lock:
            if self._projection is not None and key == self._key:
                return self._projection
            stale = self._projection
        if not self._build_lock.acquire(blocking=stale is None):
            return stale  # someone else is rebuilding; the previous map is still a true picture of an earlier state
        try:
            with self._lock:  # a caller that waited may find the work done
                if self._projection is not None and key == self._key:
                    return self._projection
            full = self.store.snapshot(with_vectors=True)
            vectors = np.asarray(full["embeddings"], dtype=np.float64) if len(full["ids"]) else np.zeros((0, 0))
            built = build_projection(full["ids"], vectors, full["documents"], full["metadatas"])
            built_key = (len(full["ids"]), max((str((m or {}).get("indexed_at", "")) for m in full["metadatas"]), default=""))
            with self._lock:
                self._projection, self._key = built, built_key
            return built
        finally:
            self._build_lock.release()

    def invalidate(self) -> None:
        """Forget the cached map: the next `get` rebuilds it. Called after a remove or merge, which can change chunk ids or
        metadata without changing (count, newest indexed_at)."""
        with self._lock:
            self._key = None

    def project_query(self, text: str) -> tuple[float, float]:
        """Place a query text on the map axes (one embedding call). Needs at least one chunk."""
        proj = self.get()
        if not proj.ids:
            raise ValueError("the index is empty: nothing to project against")
        return proj.place(self.store.embed_query(text))


_PROJECTORS: "weakref.WeakKeyDictionary[ChromaVectorStore, VectorProjector]" = weakref.WeakKeyDictionary()


def get_projector(store: ChromaVectorStore) -> VectorProjector:
    if store not in _PROJECTORS:
        _PROJECTORS[store] = VectorProjector(store)
    return _PROJECTORS[store]
