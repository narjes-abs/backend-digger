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


def test_endpoint_block_is_never_cut_from_its_request_and_response_lines():
    block = (
        "- `POST /v2/orders` creates an order.\n"
        "  - Request headers: `Authorization` (required)\n"
        "  - Response 201: order created\n"
    )
    filler = "".join(f"- `GET /v2/item{i}` returns item {i}.\n" for i in range(6))
    text = filler + block + filler
    chunks = split_documents([_doc(text)], chunk_size=200, chunk_overlap=20, min_chars=1)
    holder = [c.page_content for c in chunks if "POST /v2/orders" in c.page_content]
    assert len(holder) == 1
    assert "Request headers" in holder[0] and "Response 201" in holder[0]


def test_heading_keeps_its_request_lines_and_oversize_blocks_are_still_split():
    text = "### POST /v2/x\n- Request headers: `A` (required)\n- Response 200: ok\n\n" + "word " * 100
    chunks = split_documents([_doc(text)], chunk_size=120, chunk_overlap=0, min_chars=1)
    assert "Response 200" in next(c.page_content for c in chunks if "POST /v2/x" in c.page_content)
    assert all(len(c.page_content) <= 120 for c in chunks)
