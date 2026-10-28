"""Project index: the developer assistant's own knowledge base (docs + code summaries of this repository).

Separate from the product's knowledge base: own Chroma collection `project_docs`, own keyword file
`project_keywords.sqlite`, own manifest `project_docs_manifest.json` (all in the db dir).

What is indexed (see docs/dev-assistant.md): root README.md, `docs/**/*.md` (not `docs/diagrams/`), markdown under
`backend/core` and `backend/api`, Python under `backend/core` and `backend/api`, and the frontend files under the folder the caller names (`frontend_root`, repo-relative, e.g. the dev console).
Never read: `.env*`, anything git-ignored (root `.gitignore`), `data/`, `node_modules`, `.venv`, `graphify-out/`,
`design/reference/`. Python files are reduced to the module docstring plus signatures and docstrings (no bodies);
markdown is cut by heading; frontend files give their file name, top comment and exported names.

`location` of a chunk = file path relative to the repo root, plus the symbol (`backend/core/x.py::search`) or the
heading (`docs/a.md#Title`). Re-indexing is incremental: a file is re-embedded only when its sha256 changed.
Home and repo paths are replaced in every chunk, so no personal path reaches the index.
"""

import ast
import hashlib
import json
import os
import re
import threading
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings

from core.config import REPO_DIR, Settings, get_settings
from core.ingest.chunker import split_documents
from core.ingest.embedder import embed_in_batches
from core.ingest.loaders._common import make_doc_id
from core.retrieval import Stores, search
from core.storage import ChromaVectorStore, SQLiteKeywordStore

COLLECTION = "project_docs"
KEYWORD_FILE = "project_keywords.sqlite"
MANIFEST_FILE = "project_docs_manifest.json"
SKIP_DIRS = {".git", ".venv", "venv", "node_modules", "data", "graphify-out", "__pycache__", "dist", "build"}
SKIP_PATHS = ("docs/diagrams/", "design/reference/")
DOC_CHARS = 700  # longest docstring kept per symbol
_FRONTEND_EXPORT = re.compile(r"^export\s+(?:default\s+)?(?:async\s+)?(?:function|const|class|type|interface|enum)\s+(\w+)", re.MULTILINE)
_HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")


# ---- path hygiene ------------------------------------------------------------------------------------------------

def scrub(text: str, root: Path | None = None) -> str:
    """Replace the repo path and the home folder, so a personal path never ends up in a chunk or a tool answer."""
    for base, mark in ((str(root or REPO_DIR), "<repo>"), (str(Path.home()), "~")):
        if len(base) > 3:
            text = text.replace(base, mark)
    return text


def _glob_regex(pattern: str) -> re.Pattern[str]:
    out, i = "", 0
    while i < len(pattern):
        c = pattern[i]
        if pattern.startswith("**/", i):
            out, i = out + "(?:.*/)?", i + 3
        elif pattern.startswith("**", i):
            out, i = out + ".*", i + 2
        elif c == "*":
            out, i = out + "[^/]*", i + 1
        elif c == "?":
            out, i = out + "[^/]", i + 1
        else:
            out, i = out + re.escape(c), i + 1
    return re.compile(f"^{out}$")


class GitIgnore:
    """The subset of .gitignore syntax this repo uses: globs, `dir/`, leading `/`, `**`, `!negation`, `#` comments."""

    def __init__(self, text: str = "") -> None:
        self.rules: list[tuple[re.Pattern[str], bool, bool, bool]] = []  # (regex, negate, dir_only, has_slash)
        for raw in text.splitlines():
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            negate = line.startswith("!")
            line = line[1:] if negate else line
            dir_only = line.endswith("/")
            line = line.rstrip("/")
            has_slash = "/" in line
            self.rules.append((_glob_regex(line.lstrip("/")), negate, dir_only, has_slash))

    @classmethod
    def from_file(cls, path: Path) -> "GitIgnore":
        try:
            return cls(path.read_text(encoding="utf-8"))
        except OSError:
            return cls()

    def _matches(self, rel: str, is_dir: bool) -> bool:
        verdict = False
        for regex, negate, dir_only, has_slash in self.rules:
            if dir_only and not is_dir:
                continue
            target = rel if has_slash else rel.rsplit("/", 1)[-1]
            if regex.match(target):
                verdict = not negate
        return verdict

    def ignored(self, rel: str, is_dir: bool = False) -> bool:
        """True when the path, or any folder above it, is ignored."""
        parts = rel.split("/")
        for i in range(1, len(parts)):
            if self._matches("/".join(parts[:i]), True):
                return True
        return self._matches(rel, is_dir)


# ---- which files ----------------------------------------------------------------------------------------------------

def _included(rel: str, frontend_root: str | None = None) -> str | None:
    """Kind of an indexable file (`md`, `py`, `frontend`) or None."""
    if rel.startswith(SKIP_PATHS):
        return None
    name = rel.rsplit("/", 1)[-1]
    if name.startswith(".env"):
        return None
    if rel == "README.md" or (rel.startswith("docs/") and rel.endswith(".md")):
        return "md"
    if rel.startswith(("backend/core/", "backend/api/")) and rel.endswith(".md"):
        return "md"
    if rel == "backend/README.md":
        return "md"
    if rel.startswith(("backend/core/", "backend/api/")) and rel.endswith(".py"):
        return "py"
    if frontend_root and rel.startswith(frontend_root) and rel.endswith((".ts", ".tsx")) and not rel.endswith(".d.ts"):
        return "frontend"
    return None


def collect_files(root: Path, frontend_root: str | None = None) -> list[str]:
    """Indexable files as paths relative to `root` (posix, sorted), honouring the skip rules and `.gitignore`."""
    root = Path(root)
    ignore = GitIgnore.from_file(root / ".gitignore")
    found: list[str] = []
    for folder, dirs, files in os.walk(root):
        rel_dir = Path(folder).relative_to(root).as_posix()
        rel_dir = "" if rel_dir == "." else rel_dir
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not ignore.ignored(f"{rel_dir}/{d}".lstrip("/"), True))
        for name in files:
            rel = f"{rel_dir}/{name}".lstrip("/")
            if _included(rel, frontend_root) and not ignore.ignored(rel):
                found.append(rel)
    return sorted(found)


def file_sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


# ---- reducing files to chunks -----------------------------------------------------------------------------------

def _meta(rel: str, kind: str, location: str) -> dict[str, Any]:
    return {"doc_id": make_doc_id(rel), "source": rel, "type": kind, "location": location}


def _short(text: str | None, limit: int = DOC_CHARS) -> str:
    text = (text or "").strip()
    return text if len(text) <= limit else text[:limit].rstrip() + "..."


def _signature(node: ast.AST) -> str:
    if isinstance(node, ast.ClassDef):
        bases = ", ".join(ast.unparse(b) for b in node.bases)
        head = f"class {node.name}" + (f"({bases})" if bases else "")
    else:
        assert isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef)
        ret = f" -> {ast.unparse(node.returns)}" if node.returns else ""
        head = f"{'async ' if isinstance(node, ast.AsyncFunctionDef) else ''}def {node.name}({ast.unparse(node.args)}){ret}"
    decorators = "".join(f"@{ast.unparse(d)[:120]}\n" for d in getattr(node, "decorator_list", []))
    return decorators + head


def _python_chunks(rel: str, text: str) -> list[Document]:
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return [Document(page_content=f"{rel} (module, not parsable)", metadata=_meta(rel, "py", rel))]
    names = [n.name for n in tree.body if isinstance(n, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef)]
    header = f"{rel} (module)\n{_short(ast.get_docstring(tree))}"
    if names:
        header += "\nDefines: " + ", ".join(names)
    chunks = [Document(page_content=header, metadata=_meta(rel, "py", f"{rel}::module"))]

    def visit(body: list[ast.stmt], prefix: str) -> None:
        for node in body:
            if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
                doc = ast.get_docstring(node)
                qual = f"{prefix}{node.name}"
                if doc or not node.name.startswith("_") or getattr(node, "decorator_list", None):
                    body_text = f"{rel} :: {qual}\n{_signature(node)}" + (f"\n{_short(doc)}" if doc else "")
                    chunks.append(Document(page_content=body_text, metadata=_meta(rel, "py", f"{rel}::{qual}")))
                visit(node.body, f"{qual}.")
            elif isinstance(node, ast.If | ast.Try | ast.With):
                visit(node.body, prefix)

    visit(tree.body, "")
    return chunks


def _markdown_chunks(rel: str, text: str) -> list[Document]:
    sections: list[tuple[list[str], list[str]]] = [([], [])]  # (heading trail, lines)
    trail: list[tuple[int, str]] = []
    fenced = False
    for line in text.splitlines():
        if line.lstrip().startswith("```"):
            fenced = not fenced
        m = None if fenced else _HEADING.match(line)
        if m:
            level = len(m.group(1))
            trail = [t for t in trail if t[0] < level] + [(level, m.group(2))]
            sections.append(([t[1] for t in trail], [line]))
        else:
            sections[-1][1].append(line)
    docs: list[Document] = []
    for heading, lines in sections:
        body = "\n".join(lines).strip()
        if not body:
            continue
        title = " > ".join(heading) if heading else "Top"
        location = f"{rel}#{heading[-1]}" if heading else rel
        docs.append(Document(page_content=f"{rel} > {title}\n{body}", metadata=_meta(rel, "md", location)))
    return split_documents(docs)


def _frontend_chunks(rel: str, text: str) -> list[Document]:
    lines = text.splitlines()
    comment: list[str] = []
    for line in lines[:60]:
        s = line.strip()
        if s.startswith(("//", "/*", "*")):
            comment.append(s.strip("/* ").strip())
        elif comment and s:
            break
    exported = _FRONTEND_EXPORT.findall(text)
    body = f"{rel} (frontend)\n{_short(' '.join(c for c in comment if c), 500)}"
    if exported:
        body += "\nExports: " + ", ".join(dict.fromkeys(exported))
    return [Document(page_content=body, metadata=_meta(rel, "ts", rel))]


def file_chunks(rel: str, text: str, kind: str, root: Path | None = None) -> list[Document]:
    """Chunks of one file, paths scrubbed. Chunk text starts with the file path (it helps keyword search)."""
    docs = {"py": _python_chunks, "md": _markdown_chunks, "frontend": _frontend_chunks}[kind](rel, text)
    for d in docs:
        d.page_content = scrub(d.page_content, root)
    return docs


# ---- the index --------------------------------------------------------------------------------------------------

class ProjectIndex:
    """Collection `project_docs` + keyword file + manifest. `reindex()` is incremental; `search()` is hybrid."""

    def __init__(self, root: Path, vector: ChromaVectorStore, keyword: SQLiteKeywordStore, embeddings: Embeddings,
                 manifest_path: Path, settings: Settings | None = None, frontend_root: str | None = None) -> None:
        self.frontend_root = frontend_root
        self.root, self.vector, self.keyword, self.embeddings = Path(root), vector, keyword, embeddings
        self.manifest_path = Path(manifest_path)
        self.settings = settings or get_settings()
        self._lock = threading.Lock()

    def reindex(self, force: bool = False) -> dict[str, Any]:
        """Index new and changed files, drop removed ones. Returns the counts (and how many chunks were embedded)."""
        with self._lock:
            t0 = time.perf_counter()
            manifest = load_manifest(self.manifest_path)
            old: dict[str, dict[str, Any]] = manifest.get("files", {})
            current = {rel: file_sha(self.root / rel) for rel in collect_files(self.root, self.frontend_root)}
            removed = [r for r in old if r not in current]
            changed = [r for r, sha in current.items() if force or old.get(r, {}).get("sha") != sha]
            docs: list[Document] = []
            counts: dict[str, int] = {}
            for rel in changed:
                kind = _included(rel, self.frontend_root) or "md"
                try:
                    text = (self.root / rel).read_text(encoding="utf-8")
                except (OSError, UnicodeDecodeError):
                    counts[rel] = 0
                    continue
                chunks = file_chunks(rel, text, kind, self.root)
                for n, c in enumerate(chunks):
                    c.metadata["chunk_index"] = n
                docs.extend(chunks)
                counts[rel] = len(chunks)
            texts = [d.page_content for d in docs]
            vectors = embed_in_batches(self.embeddings, texts, self.settings.embed_batch_size, self.settings.embed_max_workers)
            for rel in [*removed, *(r for r in changed if r in old)]:  # embedding worked: now swap the old chunks out
                self._delete(rel)
            ids = [f"{d.metadata['doc_id']}:{d.metadata['chunk_index']}" for d in docs]
            self.vector.upsert_with_vectors(docs, ids, vectors)
            self.keyword.upsert(ids, texts, [d.metadata for d in docs])
            files = {r: v for r, v in old.items() if r in current and r not in changed}
            files.update({r: {"sha": current[r], "chunks": counts[r]} for r in changed})
            save_manifest(self.manifest_path, {"files": files, "last_indexed": datetime.now(UTC).isoformat(timespec="seconds"),
                                               "collection": COLLECTION})
            return {"files": len(files), "chunks": sum(v["chunks"] for v in files.values()),
                    "added": sum(1 for r in changed if r not in old), "updated": sum(1 for r in changed if r in old),
                    "removed": len(removed), "unchanged": len(files) - len(changed),
                    "embedded_chunks": len(docs), "embedded_chars": sum(len(t) for t in texts),
                    "ms": round((time.perf_counter() - t0) * 1000)}

    def _delete(self, rel: str) -> None:
        doc_id = make_doc_id(rel)
        self.vector.delete_where({"doc_id": doc_id})
        self.keyword.delete_where(doc_id=doc_id)

    def status(self) -> dict[str, Any]:
        return index_status(self.manifest_path)

    def search(self, query: str, k: int = 5) -> list[dict[str, Any]]:
        """Best chunks for a question (hybrid when enabled): [{id, source, location, score, weak, snippet}]."""
        report = search(query, None, k=k, stores=Stores(self.vector, self.keyword), settings=self.settings)
        out = []
        for h in next(iter(report.hits.values())):
            weak = h.weak or (bool(h.contributions) and "semantic" not in h.contributions)
            out.append({"id": h.id, "source": h.source, "location": h.location, "score": round(h.score, 3),
                        "weak": weak, "snippet": h.snippet})
        return out


def load_manifest(path: Path) -> dict[str, Any]:
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def save_manifest(path: Path, data: dict[str, Any]) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=1, sort_keys=True), encoding="utf-8")
    tmp.replace(path)


def index_status(manifest_path: Path, frontend_root: str | None = None) -> dict[str, Any]:
    """Size and age of the index, read from the manifest only (needs no embeddings and no API key)."""
    m = load_manifest(manifest_path)
    files = m.get("files", {})
    kinds: dict[str, int] = {}
    for rel in files:
        k = _included(rel, frontend_root) or "other"
        kinds[k] = kinds.get(k, 0) + 1
    return {"indexed": bool(files), "files": len(files), "chunks": sum(v.get("chunks", 0) for v in files.values()),
            "files_by_kind": kinds, "last_indexed": m.get("last_indexed"), "collection": COLLECTION}


def default_manifest_path(settings: Settings | None = None) -> Path:
    fake = os.getenv("RETRIEVAL_FAKE") == "1"
    return (settings or get_settings()).db_dir / ("project_docs_manifest_fake.json" if fake else MANIFEST_FILE)


def build_default_index(settings: Settings | None = None, root: Path | None = None,
                       frontend_root: str | None = None) -> ProjectIndex:
    """The real index (OpenRouter embeddings; RETRIEVAL_FAKE=1 -> fake embeddings and *_fake files)."""
    settings = settings or get_settings()
    fake = os.getenv("RETRIEVAL_FAKE") == "1"
    if fake:
        from langchain_core.embeddings import DeterministicFakeEmbedding

        emb: Embeddings = DeterministicFakeEmbedding(size=256)
    else:
        from core.ingest.embedder import make_embeddings

        emb = make_embeddings(settings)
    vector = ChromaVectorStore(emb, settings.db_dir / "chroma", COLLECTION + ("_fake" if fake else ""))
    keyword = SQLiteKeywordStore(settings.db_dir / (KEYWORD_FILE.replace(".sqlite", "_fake.sqlite") if fake else KEYWORD_FILE))
    return ProjectIndex(root or REPO_DIR, vector, keyword, emb, default_manifest_path(settings), settings, frontend_root)
