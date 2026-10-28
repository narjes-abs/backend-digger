"""The run a log line belongs to: run_id, run_name and source ("user" = chat page, "console" = developer console).

AreaFormatter appends these as fields to every line logged while a context is set. A ContextVar does not cross
into a new thread by itself: wrap the thread's work in `run_context(...)`, and start the work a run fans out
(thread pools) with `submit_in_context`, so retrieval, agent, guards and api lines carry the run that started them. For a generator that streams a response
(each step may run in another thread context) use `bind_iter`, which sets the context around every step.
"""

import contextvars
import re
from collections.abc import Callable, Iterable, Iterator
from concurrent.futures import Executor, Future
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any

SOURCES = ("user", "console")
_NAME_MAX = 80


@dataclass(frozen=True)
class RunContext:
    run_id: str
    run_name: str = ""
    source: str = "console"


_current: ContextVar[RunContext | None] = ContextVar("backend_digger_run", default=None)


def clean_name(text: str | None) -> str:
    """One short line: whitespace collapsed, cut at 80 characters."""
    return re.sub(r"\s+", " ", text or "").strip()[:_NAME_MAX]


def current_run() -> RunContext | None:
    return _current.get()


def context_fields() -> dict[str, str]:
    ctx = _current.get()
    if ctx is None:
        return {}
    fields = {"run_id": ctx.run_id, "run_name": ctx.run_name, "source": ctx.source}
    return {k: v for k, v in fields.items() if v}


@contextmanager
def run_context(run_id: str, run_name: str = "", source: str = "console") -> Iterator[RunContext]:
    ctx = RunContext(str(run_id), clean_name(run_name), source if source in SOURCES else "console")
    token = _current.set(ctx)
    try:
        yield ctx
    finally:
        _current.reset(token)


def submit_in_context(pool: Executor, fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Future:
    """`pool.submit(fn, ...)` that runs fn in a copy of the caller's context (the run carries into the worker thread).

    A fresh copy per call: one Context cannot be entered by two threads at once.
    """
    return pool.submit(contextvars.copy_context().run, fn, *args, **kwargs)


def bind_iter(items: Iterable[str], run_id: str, run_name: str = "", source: str = "console") -> Iterator[str]:
    """Yield from `items`, with the run context set while each next item is produced (not while the consumer runs)."""
    it = iter(items)
    try:
        while True:
            with run_context(run_id, run_name, source):
                try:
                    item = next(it)
                except StopIteration:
                    return
            yield item
    finally:
        close = getattr(it, "close", None)
        if close:  # a consumer that stops early (client gone): the generator's closing lines still carry the run
            with run_context(run_id, run_name, source):
                close()


_STAGE_PHASES = {"received": "Receiving", "loading": "Loading", "chunking": "Chunking", "embedding": "Embedding",
                 "writing_vectors": "Vector store", "saving": "Saving"}
_AREA_PHASES = {"retrieval": "Retrieval", "agent": "Agent", "guards": "Guards", "eval": "Evaluation"}


def phase_for(area: str, message: str, fields: dict) -> str:
    """The pipeline step that wrote a line of a run: an explicit phase= field, an ingest stage=, else the area's step.

    "" when the line has no clear step (run started, api access lines): the console then shows only the run.
    """
    if fields.get("phase"):
        return str(fields["phase"])
    if area == "ingest":
        if fields.get("stage") in _STAGE_PHASES:
            return _STAGE_PHASES[fields["stage"]]
        return "Embedding" if message.startswith("embedding batch") else "Guards" if message.startswith("chunks flagged") else ""
    return _AREA_PHASES.get(area, "")
