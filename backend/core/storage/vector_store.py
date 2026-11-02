"""ChromaVectorStore: thin wrapper over `langchain_chroma.Chroma` with a write lock.

Findings (chromadb 1.5, langchain-chroma installed in .venv): `Chroma.delete(ids=None, **kwargs)` forwards kwargs to
`collection.delete`, so `where=` filters work. `Chroma.get` returns a dict of ids/documents/metadatas.
Scores from `similarity_search_with_score` are distances (lower is closer). chromadb's docs make no explicit
thread-safety promise for an in-process PersistentClient, so all writes are serialised with a `threading.Lock`;
reads are not locked (the parallel-write test passes with this scheme).
"""

import threading
import numpy as np
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from langchain_chroma import Chroma
from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings


class ChromaVectorStore:
    def __init__(
        self,
        embeddings: Embeddings,
        persist_dir: str | Path | None = None,
        collection_name: str = "chunks",
    ) -> None:
        if persist_dir is None:
            from core.config import get_settings

            persist_dir = get_settings().db_dir / "chroma"
        Path(persist_dir).mkdir(parents=True, exist_ok=True)
        self.persist_dir = Path(persist_dir)
        self._lock = threading.Lock()
        self._chroma = Chroma(
            collection_name=collection_name,
            embedding_function=embeddings,
            persist_directory=str(persist_dir),
        )

    def upsert_documents(self, docs: Sequence[Document], ids: Sequence[str]) -> None:
        if len(docs) != len(ids):
            raise ValueError("docs and ids must have the same length")
        if not docs:
            return
        with self._lock:
            self._chroma.add_documents(
                list(docs), ids=list(ids)
            )  # Chroma upserts by id

    def upsert_with_vectors(
        self, docs: Sequence[Document], ids: Sequence[str], vectors: Sequence[Sequence[float]]
    ) -> None:
        """Store chunks with vectors computed by the caller (no embedding call is made here)."""
        if not (len(docs) == len(ids) == len(vectors)):
            raise ValueError("docs, ids and vectors must have the same length")
        if not docs:
            return
        with self._lock:
            self._chroma._collection.upsert(
                ids=list(ids),
                embeddings=[list(v) for v in vectors],
                documents=[d.page_content for d in docs],
                metadatas=[d.metadata or None for d in docs],
            )

    def get(self, ids: Sequence[str]) -> list[tuple[str, Document]]:
        res = self._chroma.get(ids=list(ids), include=["documents", "metadatas"])
        return [
            (i, Document(page_content=t or "", metadata=m or {}))
            for i, t, m in zip(res["ids"], res["documents"], res["metadatas"])
        ]

    def delete(self, ids: Sequence[str]) -> None:
        if ids:
            with self._lock:
                self._chroma.delete(ids=list(ids))

    def delete_where(self, where: dict[str, Any]) -> None:
        if not where:
            raise ValueError("delete_where needs a non-empty filter")
        with self._lock:
            self._chroma.delete(where=where)

    def ids_of_docs(self, doc_ids: Sequence[str], page: int = 500) -> list[str]:
        """The ids of every chunk of these documents (looked up in batches; no ids, no query)."""
        doc_ids = list(dict.fromkeys(doc_ids))
        out: list[str] = []
        for start in range(0, len(doc_ids), page):
            out += self._chroma._collection.get(where={"doc_id": {"$in": doc_ids[start : start + page]}}, include=[])["ids"]
        return out

    def delete_stale(self, doc_id: str, keep_ids: Sequence[str]) -> int:
        """Delete the chunks of one document whose ids are not in `keep_ids`; returns how many were removed."""
        with self._lock:
            old = self._chroma._collection.get(where={"doc_id": doc_id}, include=[])["ids"]
            keep = set(keep_ids)
            stale = [i for i in old if i not in keep]
            if stale:
                self._chroma.delete(ids=stale)
            return len(stale)

    def similarity_search(
        self, query: str, k: int = 4, filter: dict[str, Any] | None = None
    ) -> list[tuple[Document, float]]:
        return self._chroma.similarity_search_with_score(query, k=k, filter=filter)

    def count(self) -> int:
        return self._chroma._collection.count()

    def snapshot(self, with_vectors: bool = True, with_documents: bool = True, page: int = 2000) -> dict[str, Any]:
        """All chunks as {"ids", "metadatas"[, "documents"][, "embeddings"]}; `with_vectors=False` is the cheap read.

        Vectors are read page by page into one float32 matrix: asking Chroma for all of them at once builds a float64
        copy several times its size, which does not fit a small container for tens of thousands of chunks.
        """
        include = ["metadatas"] + (["documents"] if with_documents else [])
        if not with_vectors:
            return self._chroma._collection.get(include=include)
        total = self._chroma._collection.count()
        out: dict[str, Any] = {"ids": [], "metadatas": [], "embeddings": np.zeros((0, 0), dtype=np.float32)}
        if with_documents:
            out["documents"] = []
        rows = 0
        for offset in range(0, total, page):
            res = self._chroma._collection.get(include=include + ["embeddings"], limit=page, offset=offset)
            vecs = np.asarray(res["embeddings"], dtype=np.float32)
            if not len(res["ids"]):
                break
            if rows == 0:
                out["embeddings"] = np.zeros((total, vecs.shape[1]), dtype=np.float32)
            take = min(len(res["ids"]), total - rows)  # a write between pages can add rows; the matrix keeps the count it was sized for
            out["embeddings"][rows : rows + take] = vecs[:take]
            out["ids"] += list(res["ids"])[:take]
            out["metadatas"] += list(res["metadatas"])[:take]
            if with_documents:
                out["documents"] += list(res["documents"])[:take]
            rows += take
        out["embeddings"] = out["embeddings"][:rows]
        return out

    def chunks_of(self, doc_id: str) -> dict[str, Any]:
        """The chunks of one document as {"ids", "documents", "metadatas", "embeddings"}, ordered by chunk index."""
        res = self._chroma._collection.get(where={"doc_id": doc_id}, include=["documents", "metadatas", "embeddings"])
        order = sorted(range(len(res["ids"])), key=lambda i: (res["metadatas"][i] or {}).get("chunk_index", 0))
        return {k: [res[k][i] for i in order] for k in ("ids", "documents", "metadatas", "embeddings")}

    def chunks_by_ids(self, ids: Sequence[str]) -> dict[str, Any]:
        """The chunks with these ids as {"ids", "documents", "metadatas", "embeddings"} (unknown ids are left out)."""
        res = self._chroma._collection.get(ids=list(ids), include=["documents", "metadatas", "embeddings"])
        return {k: list(res[k]) for k in ("ids", "documents", "metadatas", "embeddings")}

    def embed_query(self, text: str) -> list[float]:
        """Embed one query text with the store's embedding function (one embedding call)."""
        return list(self._chroma._embedding_function.embed_query(text))  # type: ignore[union-attr]
