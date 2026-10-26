"""Pick a loader by file extension. Every loader returns Documents or raises IngestFileError."""

from pathlib import Path

from langchain_core.documents import Document

from core.ingest.errors import IngestFileError
from core.ingest.loaders.json_loader import load_json
from core.ingest.loaders.latex_loader import load_latex
from core.ingest.loaders.pdf_loader import load_pdf
from core.ingest.loaders.text_loader import load_text

LOADERS = {".txt": load_text, ".md": load_text, ".json": load_json, ".tex": load_latex, ".pdf": load_pdf}


def load_file(path: str | Path, root: str | Path | None = None) -> list[Document]:
    """Load one file into Documents. `root` makes `source` relative to the ingest folder."""
    path = Path(path)
    loader = LOADERS.get(path.suffix.lower())
    if loader is None:
        raise IngestFileError("unsupported_type", f"unsupported file type: {path.suffix or 'none'}")
    return loader(path, Path(root) if root is not None else None)
