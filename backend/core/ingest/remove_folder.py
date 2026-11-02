"""Remove one whole source (a folder of the Data sources map) from every store, as if it had never been ingested.

`plan_folder_removal` reads the current state once into a frozen `RemovalPlan`; the preview counts and the removal
both come from it, so they cannot disagree. `remove_folder` is safe to run again after a stop at any step: it is
built from what is left, documents are marked `failed / delete_incomplete` first and their rows are deleted last,
and every trace is reachable from something that is still there when the step before it is done:

  mark documents -> chunks (vector, keyword) -> original files -> run history (one transaction per run) -> documents

Run history, per run the folder took part in, is one `SQLiteRecordStore.remove_run_share` transaction: a run that holds
nothing else goes, a run shared with other folders loses the folder's share of files, chunks and failed, so the console
totals equal those of a run that never had the folder. The same commit deletes the folder's stage/error/flag rows of the
run and clears `last_run_id` of its documents, so a stop leaves each run either untouched or finished, and a second pass
(planned from what is left) takes nothing off twice.

What a run's share is, from how `pipeline.run_ingest` writes the row (files = every collected file, chunks = chunks written
by files that changed, failed = files that failed), decided per run:
  files   distinct files of the folder with a stage row in the run, plus its documents whose `last_run_id` is the run
          (every collected file leaves stage rows, unchanged ones too, so they are counted in the run's files).
  chunks  per file, the `writing_vectors` count of its stage rows when the file reached `saving` without being
          `unchanged`; the document's chunk count only for a file with no stage rows. Not the document's current count:
          a document re-indexed by a later run (or merged) no longer says what an earlier run wrote.
  failed  distinct files of the folder with an error row in the run.
Only a `done` run has chunks and failed written (a run that stopped keeps the 0s it started with), so only those runs
shrink them; a `running` run is left alone (it writes its totals when it ends, and the removal is refused anyway).

Left on purpose: logs, chat history, evaluation runs and test sets, profiles (settings only, no source references),
`deploy-seed/`.
"""

import os
import shutil
import threading
import time
from collections import defaultdict
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from core.config import get_settings
from core.eval.testset import load_testset
from core.ingest.pipeline import _doc_lock
from core.ingest.quarantine import name_variants
from core.ingest.reindex import staging_root
from core.logs import get_logger, log_event
from core.retrieval.projection import VectorProjector
from core.storage import ChromaVectorStore, SQLiteKeywordStore, SQLiteRecordStore

TOP_LEVEL = "top-level files"
BATCH = 50  # documents per lock-and-delete round
_IDS = 500  # chunk ids per delete call

Progress = Callable[..., None]


def check_folder_name(name: str) -> str:
    """The name as given when it can name a folder of the map; ValueError with a readable message otherwise."""
    if not name.strip() or len(name) > 200 or "/" in name or any(ord(c) < 32 or ord(c) == 127 for c in name):
        raise ValueError("A folder name is 1 to 200 characters, with no '/' and no control characters.")
    return name


def folder_of(source: str) -> str:
    """The group of a document: the first path segment of its source, or `top-level files` when it has none.

    Same rule as `folderOf()` in the console's map code (leading slashes stripped; a `/` at index 0 gives no folder)."""
    path = source.lstrip("/")
    cut = path.find("/")
    return path[:cut] if cut > 0 else TOP_LEVEL


@dataclass(frozen=True)
class Dirs:
    raw: Path
    failed: Path
    staging: Path

    @classmethod
    def from_settings(cls) -> "Dirs":
        settings = get_settings()
        return cls(settings.raw_dir, settings.failed_dir, staging_root())


@dataclass(frozen=True)
class DocRef:
    doc_id: str
    source: str


@dataclass(frozen=True)
class RunShare:
    """What one run loses when the folder goes: the files whose rows go, the amounts off its totals, or the whole row."""
    run_id: str
    files: tuple[str, ...]  # files of the folder with stage/error/flag rows or a document on this run
    files_delta: int
    chunks_delta: int
    failed_delta: int
    drop: bool  # nothing but the folder is left in the run

    @property
    def shrinks(self) -> bool:
        return not self.drop and bool(self.files_delta or self.chunks_delta or self.failed_delta)


@dataclass(frozen=True)
class RemovalPlan:
    name: str
    dirs: Dirs
    documents: tuple[DocRef, ...]
    doc_chunk_ids: tuple[str, ...]  # vector chunks of those documents
    orphan_chunk_ids: tuple[str, ...]  # vector chunks that name the folder in their metadata but have no document
    keyword_ids: tuple[str, ...]
    raw_files: tuple[Path, ...]
    failed_folders: tuple[Path, ...]
    staged_files: tuple[Path, ...]
    run_shares: tuple[RunShare, ...]  # every run the folder took part in
    stage_keys: tuple[tuple[str, str], ...]  # (run id, file) of stage rows
    error_keys: tuple[tuple[str, str], ...]  # one per error row
    flag_keys: tuple[tuple[str, str], ...]  # one per flag row
    indexing: tuple[str, ...]  # files of the folder being indexed now
    testset_questions: int

    @property
    def chunk_ids(self) -> tuple[str, ...]:
        return self.doc_chunk_ids + self.orphan_chunk_ids

    @property
    def empty(self) -> bool:
        return not (self.documents or self.chunk_ids or self.keyword_ids or self.raw_files or self.failed_folders
                    or self.staged_files or self.stage_keys or self.error_keys or self.flag_keys)

    @property
    def run_ids(self) -> tuple[str, ...]:
        """Runs that go whole: nothing but the folder is left in them."""
        return tuple(s.run_id for s in self.run_shares if s.drop)

    @property
    def blocked(self) -> bool:
        return bool(self.indexing)

    def counts(self) -> dict[str, Any]:
        """The preview: exactly what `remove_folder` will delete."""
        return {"name": self.name, "documents": len(self.documents), "chunks": len(self.chunk_ids),
                "keyword_rows": len(self.keyword_ids), "flags": len(self.flag_keys), "errors": len(self.error_keys),
                "raw_files": len(self.raw_files), "failed_folders": len(self.failed_folders), "runs": len(self.run_ids),
                "runs_shrunk": sum(s.shrinks for s in self.run_shares), "testset_questions": self.testset_questions,
                "indexing": list(self.indexing), "blocked": self.blocked}


def _entries(folder: Path, runs: set[str], names: set[str], want_dirs: bool) -> list[Path]:
    """The entries named in `names` inside the folders of known runs under `folder` (other folders there are not ours)."""
    found = []
    for run in sorted(runs):
        base = folder / run
        if base.is_symlink() or not base.is_dir():
            continue
        with os.scandir(base) as it:
            found += [Path(e.path) for e in it if e.name in names and (e.is_dir(follow_symlinks=False) if want_dirs else e.is_file(follow_symlinks=False))]
    return sorted(found)


def _staged(folder: Path, name: str, sources: set[str]) -> list[Path]:
    if not folder.is_dir():
        return []
    found = []
    for run in os.scandir(folder):
        if not run.is_dir(follow_symlinks=False):
            continue
        for path in Path(run.path).rglob("*"):
            rel = path.relative_to(run.path).as_posix()
            if path.is_file() and (rel in sources or (name != TOP_LEVEL and folder_of(rel) == name)):
                found.append(path)
    return sorted(found)


def _testset_questions(sources: set[str]) -> int:
    """Test questions that expect one of the sources, by path or by bare file name (the built-in set stores names, so a
    same-named file of another folder counts too: it is only a warning)."""
    wanted = sources | {s.rsplit("/", 1)[-1] for s in sources}
    try:
        return sum(1 for item in load_testset() if wanted & set(item.expected_sources))
    except (OSError, ValueError):
        return 0  # an unreadable test set only costs the warning


def _run_shares(docs: list[dict], mine: dict[str, list[dict]], run_status: dict[str, str], dropped: set[str]) -> tuple[RunShare, ...]:
    """One share per run the folder took part in (formulas: module docstring)."""
    rows: dict[str, dict[str, list[dict]]] = defaultdict(lambda: defaultdict(list))
    for table, found in mine.items():
        for r in found:
            rows[r["run_id"]][table].append(r)
    on_run: dict[str, dict[str, dict]] = defaultdict(dict)
    for d in docs:
        on_run[d["last_run_id"]][d["source"]] = d

    shares = []
    for run in sorted(r for r in {*rows, *on_run} if r):
        stages = rows[run]["ingest_stages"]
        by_file: dict[str, dict[str, dict]] = defaultdict(dict)
        for r in stages:
            by_file[r["file"]][r["stage"]] = r
        docs_here = on_run[run]
        counted = run_status.get(run) not in (None, "running")  # a missing row has nothing to lower, a running one writes its totals at the end
        written = 0
        if run_status.get(run) == "done":
            for file, st in by_file.items():
                saved = st.get("saving")
                if saved and saved["status"] == "done" and saved["message"] != "unchanged":
                    written += int((st.get("writing_vectors") or {}).get("done") or 0)
            written += sum(int(d["chunks"] or 0) for f, d in docs_here.items() if f not in by_file and d["status"] == "indexed")
        failed = {r["file"] for r in rows[run]["ingest_errors"]} if run_status.get(run) == "done" else set()
        files = {*by_file, *docs_here}
        every = files | {r["file"] for t in ("ingest_errors", "ingest_flags") for r in rows[run][t]}
        shares.append(RunShare(run, tuple(sorted(every)), len(files) if counted else 0, written, len(failed), run in dropped))
    return tuple(shares)


def plan_folder_removal(
    name: str,
    records: SQLiteRecordStore,
    vector: ChromaVectorStore,
    keyword: SQLiteKeywordStore,
    dirs: Dirs,
    active_files: Iterable[str] = (),
) -> RemovalPlan:
    """Everything of the folder `name` that exists now, in every store. Reads only."""
    inside = lambda file: bool(file) and folder_of(file) == name  # run-level rows have no file
    all_docs = records.query("documents")
    docs = sorted((d for d in all_docs if inside(d["source"])), key=lambda d: d["doc_id"])
    rest = [d for d in all_docs if not inside(d["source"])]
    tables = {t: records.query(t) for t in ("ingest_stages", "ingest_errors", "ingest_flags")}
    mine = {t: [r for r in rows if inside(r["file"])] for t, rows in tables.items()}
    sources = {d["source"] for d in docs} | {r["file"] for rows in mine.values() for r in rows}

    doc_ids = [d["doc_id"] for d in docs]
    doc_chunks = vector.ids_of_docs(doc_ids)
    light = vector.snapshot(with_vectors=False, with_documents=False)
    named = {i: str((m or {}).get("source") or "") for i, m in zip(light["ids"], light["metadatas"])}
    own_chunks = set(doc_chunks)
    orphans = sorted(i for i, src in named.items() if inside(src) and i not in own_chunks)
    sources |= {named[i] for i in orphans}
    refs = keyword.chunk_refs()
    known = set(doc_ids)
    keyword_ids = sorted({i for i, doc, src in refs if doc in known or inside(src or "")})
    sources |= {src for _, _, src in refs if inside(src or "")}

    others = {n for d in rest for n in name_variants(d["source"])}
    # a current name is unique to its source; an older lossy one may belong to another document, which keeps it
    names = {name_variants(s)[0] for s in sources} | {n for s in sources for n in name_variants(s)[1:]} - others

    run_status = {r["run_id"]: r["status"] for r in records.query("ingest_runs")}
    known_runs = {r for r in (*run_status, *(d.get("last_run_id") for d in all_docs), *(r["run_id"] for rows in tables.values() for r in rows)) if r}
    linked = {d["last_run_id"] for d in docs} | {r["run_id"] for rows in mine.values() for r in rows}
    shared = {d.get("last_run_id") for d in rest} | {r["run_id"] for t, rows in tables.items() for r in rows if not inside(r["file"])}
    running = {r for r, status in run_status.items() if status == "running"}
    active = set(active_files)

    return RemovalPlan(
        name=name,
        dirs=dirs,
        documents=tuple(DocRef(d["doc_id"], d["source"]) for d in docs),
        doc_chunk_ids=tuple(sorted(doc_chunks)),
        orphan_chunk_ids=tuple(orphans),
        keyword_ids=tuple(keyword_ids),
        raw_files=tuple(_entries(dirs.raw, known_runs, names, want_dirs=False)),
        failed_folders=tuple(_entries(dirs.failed, known_runs, names, want_dirs=True)),
        staged_files=tuple(_staged(dirs.staging, name, sources)),
        run_shares=_run_shares(docs, mine, run_status, {r for r in linked if r in run_status and r not in shared and r not in running}),
        stage_keys=tuple(sorted({(r["run_id"], r["file"]) for r in mine["ingest_stages"]})),
        error_keys=tuple(sorted((r["run_id"], r["file"]) for r in mine["ingest_errors"])),
        flag_keys=tuple(sorted((r["run_id"], r["file"]) for r in mine["ingest_flags"])),
        indexing=tuple(sorted({f for f in active if inside(f)} | {r["file"] for r in mine["ingest_stages"] if r["run_id"] in running})),
        testset_questions=_testset_questions(sources),
    )


def _in_parts(items: Sequence[Any], size: int = _IDS) -> Iterable[Sequence[Any]]:
    for start in range(0, len(items), size):
        yield items[start : start + size]


def _prune_empty(folder: Path, stop: Path) -> None:
    """Remove `folder` and its parents while they are empty, never `stop` itself."""
    while folder != stop and stop in folder.parents:
        try:
            folder.rmdir()
        except OSError:
            return  # not empty (or already gone)
        folder = folder.parent


def remove_folder(
    plan: RemovalPlan,
    records: SQLiteRecordStore,
    vector: ChromaVectorStore,
    keyword: SQLiteKeywordStore,
    projector: VectorProjector,
    progress: Progress | None = None,
) -> dict[str, Any]:
    """Delete everything in `plan`. Progress counts documents; the message names the step. Returns the plan's counts."""
    report = progress or (lambda *a, **k: None)
    log, total, started = get_logger("ingest"), len(plan.documents), time.perf_counter()
    log_event(log, "INFO", "folder removal started", folder=plan.name, documents=total, chunks=len(plan.chunk_ids))
    try:
        report(0, total, "Marking documents")
        for doc in plan.documents:
            records.update("documents", doc.doc_id, {"status": "failed", "error_code": "delete_incomplete"})

        report(0, total, "Removing chunks from search")
        for part in _in_parts(plan.chunk_ids):
            vector.delete(part)
        for part in _in_parts(plan.keyword_ids):
            keyword.delete_ids(part)

        report(0, total, "Removing original files")
        for files, stop in ((plan.raw_files, plan.dirs.raw), (plan.staged_files, plan.dirs.staging)):
            for path in files:
                path.unlink(missing_ok=True)
                _prune_empty(path.parent, stop)
        for folder in plan.failed_folders:
            if folder.exists():
                shutil.rmtree(folder)
            _prune_empty(folder.parent, plan.dirs.failed)

        report(0, total, "Removing run history")
        for share in plan.run_shares:
            records.remove_run_share(share.run_id, share.files, share.files_delta, share.chunks_delta, share.failed_delta, share.drop)

        for start in range(0, total, BATCH):
            batch = plan.documents[start : start + BATCH]
            report(start, total, "Removing documents")
            locks = [_doc_lock(d.doc_id) for d in batch]  # plan.documents is sorted by id, so every run takes them in one order
            for lock in locks:
                lock.acquire()
            try:
                ids = [d.doc_id for d in batch]
                vector.delete_where({"doc_id": {"$in": ids}})  # chunks written since the plan was read
                for doc_id in ids:
                    keyword.delete_where(doc_id=doc_id)
                records.batch_delete("documents", ids)
            finally:
                for lock in locks:
                    lock.release()
        report(total, total, "Done")
    finally:
        projector.invalidate()  # also deletes the saved map file; a stop half way must not leave the old map
    log_event(log, "INFO", "folder removal finished", folder=plan.name, documents=total,
              ms=round((time.perf_counter() - started) * 1000))
    return plan.counts()


class FolderRemovals:
    """Which folders are being removed now (one removal per folder), shared by the removal, upload and re-index routes.

    `lock` makes "check, then start" atomic: the removal claims its folder under it, and an upload or re-index
    checks and submits under it, so none can slip into a folder just as its removal begins."""

    def __init__(self) -> None:
        self.lock = threading.RLock()
        self._names: set[str] = set()

    def claim(self, name: str, busy_files: Iterable[str] = ()) -> str | None:
        """Claim the folder: None. A readable reason when it is already being removed or one of its files is busy."""
        with self.lock:
            if name in self._names:
                return f"{name} is already being removed."
            if any(folder_of(f) == name for f in busy_files if f):
                return f"A file of {name} is being indexed right now; remove the folder when the run has finished."
            self._names.add(name)
            return None

    def release(self, name: str) -> None:
        with self.lock:
            self._names.discard(name)

    def removing(self, files: Iterable[str]) -> str | None:
        """The first folder among those of `files` that is being removed, else None."""
        with self.lock:
            return next((f for f in map(folder_of, files) if f in self._names), None)
