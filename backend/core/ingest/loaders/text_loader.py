"""Loader for .txt and .md files, built on LangChain's TextLoader."""

from pathlib import Path

from langchain_community.document_loaders import TextLoader
from langchain_core.documents import Document

from core.ingest.errors import IngestFileError
from core.ingest.loaders._common import base_metadata


def load_text(path: Path, root: Path | None = None) -> list[Document]:
    path = Path(path)
    try:
        docs = TextLoader(str(path), encoding="utf-8").load()
    except UnicodeDecodeError as exc:
        raise IngestFileError("parse_failed", f"not valid UTF-8 text: {exc.reason}") from exc
    except OSError as exc:
        raise IngestFileError("parse_failed", f"cannot read file: {exc.strerror}") from exc
    except RuntimeError as exc:  # TextLoader wraps other read errors in RuntimeError
        raise IngestFileError("parse_failed", f"cannot read file: {exc}") from exc
    text = "\n".join(d.page_content for d in docs)
    if not text.strip():
        raise IngestFileError("empty_file", "file has no text")
    meta = base_metadata(path, root, path.suffix.lower().lstrip("."), "document")
    return [Document(page_content=text, metadata=meta)]
