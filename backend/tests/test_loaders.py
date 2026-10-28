from pathlib import Path

import pytest

from core.ingest.errors import IngestFileError
from core.ingest.loaders import load_file

FIX = Path(__file__).parent / "fixtures" / "ingest"


def test_markdown_and_txt():
    docs = load_file(FIX / "sample.md", FIX)
    assert len(docs) == 1 and "GET /orders" in docs[0].page_content
    assert docs[0].metadata["source"] == "sample.md" and docs[0].metadata["type"] == "md"
    assert load_file(FIX / "sample.txt", FIX)[0].metadata["type"] == "txt"


def test_doc_id_is_stable_and_depends_on_source():
    a = load_file(FIX / "sample.md", FIX)[0].metadata["doc_id"]
    assert a == load_file(FIX / "sample.md", FIX)[0].metadata["doc_id"]
    assert a != load_file(FIX / "sample.txt", FIX)[0].metadata["doc_id"]


def test_tiny_json_is_one_document():
    docs = load_file(FIX / "sample.json", FIX)
    assert len(docs) == 1 and docs[0].metadata["location"] == "$"
    assert "paths./orders.get.summary: List orders" in docs[0].page_content
    assert docs[0].metadata["type"] == "json"


def test_json_groups_endpoint_with_description(tmp_path):
    import json

    op = {"summary": "Refund", "description": "Refunds a payment. " + "x " * 250, "tags": ["pay"]}
    spec = {"info": {"version": "2"}, "paths": {"/p": {"post": dict(op)}, "/q": {"get": dict(op)}}}
    (tmp_path / "api.json").write_text(json.dumps(spec))
    from core.ingest.chunker import split_documents

    docs = load_file(tmp_path / "api.json", tmp_path)
    ops = {d.metadata["location"]: d for d in docs}
    assert "paths./p" in ops and "paths./q" in ops
    assert "Refunds a payment" in ops["paths./p"].page_content
    assert "post.description: Refunds" in ops["paths./p"].page_content
    assert split_documents(docs)  # chunkable


def test_latex_strips_markup_and_keeps_sections():
    docs = load_file(FIX / "sample.tex", FIX)
    assert [d.metadata["location"] for d in docs] == ["preamble", "Refund flow", "Limits"]
    text = " ".join(d.page_content for d in docs)
    assert "\\" not in text and "{" not in text and "hidden comment" not in text
    assert "refund returns money" in text


def test_pdf_pages():
    docs = load_file(FIX / "sample.pdf", FIX)
    assert [d.metadata["location"] for d in docs] == ["page 1", "page 2"]
    assert "Refund policy" in docs[0].page_content


@pytest.mark.parametrize(
    "name, code",
    [
        ("invalid.json", "parse_failed"),
        ("empty.txt", "empty_file"),
        ("no_text.pdf", "pdf_no_text"),
        ("encrypted.pdf", "pdf_encrypted"),
        ("unsupported.xyz", "unsupported_type"),
    ],
)
def test_error_codes(name, code):
    with pytest.raises(IngestFileError) as err:
        load_file(FIX / name, FIX)
    assert err.value.code == code


def test_source_is_relative_to_root(tmp_path):
    sub = tmp_path / "docs"
    sub.mkdir()
    (sub / "a.md").write_text("hello")
    assert load_file(sub / "a.md", tmp_path)[0].metadata["source"] == "docs/a.md"


def test_unreadable_file_message_has_no_absolute_path(tmp_path):
    from core.ingest.errors import IngestFileError, path_safe
    assert path_safe(f"cannot read file: Error loading {tmp_path}/sub/a.txt") == "cannot read file: Error loading a.txt"
    assert path_safe("invalid JSON at line 3") == "invalid JSON at line 3"
    err = IngestFileError("parse_failed", f"[Errno 2] No such file or directory: '{tmp_path / 'gone.json'}'")
    assert str(tmp_path) not in err.message and "gone.json" in err.message
