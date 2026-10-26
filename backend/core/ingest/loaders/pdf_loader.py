"""Loader for .pdf files, built on LangChain's PyPDFLoader (one Document per page with text)."""

from pathlib import Path

from langchain_community.document_loaders import PyPDFLoader
from langchain_core.documents import Document
from pypdf import PdfReader
from pypdf.errors import PyPdfError

from core.ingest.errors import IngestFileError
from core.ingest.loaders._common import base_metadata


def load_pdf(path: Path, root: Path | None = None) -> list[Document]:
    path = Path(path)
    try:
        if PdfReader(str(path)).is_encrypted:
            raise IngestFileError("pdf_encrypted", "PDF is password protected")
        pages = PyPDFLoader(str(path)).load()
    except IngestFileError:
        raise
    except (PyPdfError, OSError, ValueError, KeyError) as exc:
        raise IngestFileError("parse_failed", f"cannot read PDF: {exc}") from exc
    docs = []
    for page in pages:
        if page.page_content.strip():
            number = int(page.metadata.get("page", 0)) + 1
            docs.append(
                Document(
                    page_content=page.page_content,
                    metadata=base_metadata(path, root, "pdf", f"page {number}"),
                )
            )
    if not docs:
        raise IngestFileError("pdf_no_text", "PDF has no extractable text (scanned images?)")
    return docs
