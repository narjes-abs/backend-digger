"""Loader for .tex files.

Own light stripping (LangChain has a LaTeX splitter but no LaTeX loader that strips markup). One
Document per section; the section title goes in `location` ("preamble" for text before the first one).
"""

import re
from pathlib import Path

from langchain_core.documents import Document

from core.ingest.errors import IngestFileError
from core.ingest.loaders._common import base_metadata

_SECTION = re.compile(r"\\(?:chapter|section|subsection|subsubsection)\*?\{([^}]*)\}")
_COMMENT = re.compile(r"(?<!\\)%.*")
_ENV = re.compile(r"\\(?:begin|end)\{[^}]*\}(?:\[[^\]]*\])?")
_CMD_ARG = re.compile(r"\\(?:textbf|textit|emph|texttt|underline|item)\s*\{([^}]*)\}")
_CMD = re.compile(r"\\[a-zA-Z]+\*?(?:\[[^\]]*\])?")


def _clean(text: str) -> str:
    text = _COMMENT.sub("", text)
    text = _ENV.sub("", text)
    text = _CMD_ARG.sub(r"\1", text)
    text = text.replace("\\item", "-")
    text = _CMD.sub("", text)
    text = re.sub(r"[{}]", "", text).replace("\\_", "_").replace("\\&", "&").replace("\\%", "%")
    return re.sub(r"\n{3,}", "\n\n", re.sub(r"[ \t]+", " ", text)).strip()


def load_latex(path: Path, root: Path | None = None) -> list[Document]:
    path = Path(path)
    try:
        raw = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise IngestFileError("parse_failed", f"cannot read file: {exc}") from exc
    if not raw.strip():
        raise IngestFileError("empty_file", "file has no text")
    body = raw
    start = re.search(r"\\begin\{document\}", raw)
    if start:
        body = raw[start.end():]
        body = re.sub(r"\\end\{document\}.*", "", body, flags=re.DOTALL)
    parts: list[tuple[str, str]] = []
    pos, title = 0, "preamble"
    for m in _SECTION.finditer(body):
        parts.append((title, body[pos:m.start()]))
        title, pos = m.group(1).strip() or "section", m.end()
    parts.append((title, body[pos:]))
    docs = []
    for title, chunk in parts:
        text = _clean(chunk)
        if text:
            docs.append(
                Document(
                    page_content=f"{title}\n{text}" if title != "preamble" else text,
                    metadata=base_metadata(path, root, "tex", title),
                )
            )
    if not docs:
        raise IngestFileError("empty_file", "file has no text after removing markup")
    return docs
