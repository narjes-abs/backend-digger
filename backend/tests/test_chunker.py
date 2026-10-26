from langchain_core.documents import Document

from core.ingest.chunker import split_documents, split_with_stats


def _doc(text, source="a.md"):
    return Document(
        page_content=text,
        metadata={"doc_id": "id-" + source, "source": source, "type": "md", "location": "document"},
    )


def test_splits_and_numbers_chunks():
    chunks = split_documents([_doc("word " * 200)], chunk_size=100, chunk_overlap=10)
    assert len(chunks) > 3
    assert [c.metadata["chunk_index"] for c in chunks] == list(range(len(chunks)))
    assert all(len(c.page_content) <= 100 for c in chunks)


def test_keeps_loader_metadata():
    chunk = split_documents([_doc("short text but long enough to keep as a chunk, yes")])[0]
    assert chunk.metadata["source"] == "a.md" and chunk.metadata["type"] == "md"
    assert chunk.metadata["location"] == "document" and chunk.metadata["doc_id"] == "id-a.md"


def test_chunk_index_restarts_per_file():
    chunks = split_documents([_doc("word " * 100, "a.md"), _doc("word " * 100, "b.md")], 100, 0)
    first_b = next(c for c in chunks if c.metadata["source"] == "b.md")
    assert first_b.metadata["chunk_index"] == 0


def test_defaults_come_from_settings(monkeypatch):
    monkeypatch.setenv("CHUNK_SIZE", "50")
    monkeypatch.setenv("CHUNK_OVERLAP", "0")
    chunks = split_documents([_doc("word " * 100)])
    assert all(len(c.page_content) <= 50 for c in chunks)


def test_short_chunks_are_dropped_and_counted():
    docs = [_doc("$\nopenapi: 3.0.3", "a.json"), _doc("A real paragraph about the refunds endpoint and its rules.", "a.json")]
    chunks, skipped = split_with_stats(docs)
    assert skipped == 1 and len(chunks) == 1 and chunks[0].metadata["chunk_index"] == 0
    assert split_documents(docs) == chunks


def test_min_chunk_chars_comes_from_settings(monkeypatch):
    monkeypatch.setenv("MIN_CHUNK_CHARS", "5")
    assert split_with_stats([_doc("tiny one")])[1] == 0
    monkeypatch.setenv("MIN_CHUNK_CHARS", "100")
    assert split_with_stats([_doc("tiny one")]) == ([], 1)
