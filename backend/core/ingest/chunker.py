"""Split Documents into chunks with LangChain's RecursiveCharacterTextSplitter, dropping junk chunks."""

from langchain_core.documents import Document
from langchain_text_splitters import RecursiveCharacterTextSplitter

from core.config import get_settings


def split_with_stats(
    docs: list[Document],
    chunk_size: int | None = None,
    chunk_overlap: int | None = None,
    min_chars: int | None = None,
) -> tuple[list[Document], int]:
    """Chunk the docs and drop chunks shorter than `min_chars` (settings.min_chunk_chars, e.g. a lone header line).

    Returns `(chunks, skipped)`. Loader metadata is kept; `chunk_index` counts the kept chunks per source file.
    """
    settings = get_settings()
    size = settings.chunk_size if chunk_size is None else chunk_size
    overlap = settings.chunk_overlap if chunk_overlap is None else chunk_overlap
    minimum = settings.min_chunk_chars if min_chars is None else min_chars
    splitter = RecursiveCharacterTextSplitter(chunk_size=size, chunk_overlap=overlap)
    raw = splitter.split_documents(docs)
    chunks = [c for c in raw if len(c.page_content.strip()) >= minimum]
    counters: dict[str, int] = {}
    for chunk in chunks:
        key = chunk.metadata.get("doc_id", "")
        chunk.metadata["chunk_index"] = counters.get(key, 0)
        counters[key] = counters.get(key, 0) + 1
    return chunks, len(raw) - len(chunks)


def split_documents(
    docs: list[Document],
    chunk_size: int | None = None,
    chunk_overlap: int | None = None,
    min_chars: int | None = None,
) -> list[Document]:
    return split_with_stats(docs, chunk_size, chunk_overlap, min_chars)[0]
