"""Split Documents into chunks with LangChain's RecursiveCharacterTextSplitter, dropping junk chunks.

Text and markdown documents are first cut into blocks (a line with the indented lines and `Request`/`Response` lines
under it, or a heading with what follows it up to the next heading line) and the blocks are packed into chunks, so an
endpoint is never cut away from its request and response lines. A block longer than the chunk size is split as usual.
"""

import re

from langchain_core.documents import Document
from langchain_text_splitters import RecursiveCharacterTextSplitter

from core.config import get_settings

_TEXT_TYPES = {"md", "txt"}
_CONTINUATION = re.compile(r"^\s*[-*]?\s*(Request|Response)\b", re.IGNORECASE)


def _blocks(text: str) -> list[str]:
    blocks: list[list[str]] = []
    for line in text.split("\n"):
        goes_with_previous = bool(blocks) and (
            not line.strip() or line[:1] in (" ", "\t") or _CONTINUATION.match(line) is not None
        )
        if goes_with_previous:
            blocks[-1].append(line)
        else:
            blocks.append([line])
    return ["\n".join(b) for b in blocks]


def _pack(doc: Document, size: int, splitter: RecursiveCharacterTextSplitter) -> list[Document]:
    pieces: list[str] = []
    current = ""
    for block in _blocks(doc.page_content):
        block = block.rstrip("\n")
        if len(block) > size:
            if current.strip():
                pieces.append(current)
            current = ""
            pieces.extend(splitter.split_text(block))
        elif current and len(current) + 1 + len(block) > size:
            pieces.append(current)
            current = block
        else:
            current = f"{current}\n{block}" if current else block
    if current.strip():
        pieces.append(current)
    return [Document(page_content=p, metadata=dict(doc.metadata)) for p in pieces]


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
    raw: list[Document] = []
    for doc in docs:
        if doc.metadata.get("type") in _TEXT_TYPES:
            raw.extend(_pack(doc, size, splitter))
        else:
            raw.extend(splitter.split_documents([doc]))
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
