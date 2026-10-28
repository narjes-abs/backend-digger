from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime

import pytest

from core.analytics import errors
from core.logs import get_logger, log_event, reset_loggers
from core.logs.reader import (
    area_stats,
    list_runs,
    parse_line,
    raw_lines,
    read_entries,
    run_index,
)
from core.logs.run_context import bind_iter, current_run, run_context, submit_in_context

NOW = datetime(2026, 10, 28, 12, 0, tzinfo=UTC)


@pytest.fixture
def logs_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("LOGS_DIR", str(tmp_path))
    monkeypatch.delenv("LOG_LEVEL", raising=False)
    monkeypatch.delenv("LOG_ECHO", raising=False)
    reset_loggers()
    yield tmp_path
    reset_loggers()


def _lines(logs_dir, area):
    return (logs_dir / f"{area}.log").read_text(encoding="utf-8").splitlines()


def test_context_adds_fields_and_values_with_spaces_parse(logs_dir):
    with run_context("r1", "Uploaded files today", "console"):
        log_event(get_logger("api"), "INFO", "hello", n=1)
    assert current_run() is None
    log_event(get_logger("api"), "INFO", "outside")
    inside, outside = _lines(logs_dir, "api")
    assert 'run_id=r1 run_name="Uploaded files today" source=console' in inside
    assert "run_id" not in outside
    assert parse_line(inside)["fields"] == {"n": "1", "run_id": "r1", "run_name": "Uploaded files today", "source": "console"}


def test_explicit_run_id_is_not_duplicated(logs_dir):
    with run_context("r1", "x", "console"):
        log_event(get_logger("ingest"), "INFO", "run started", run_id="r1")
    assert _lines(logs_dir, "ingest")[0].count("run_id=") == 1


def test_bind_iter_sets_context_only_while_producing(logs_dir):
    seen = []

    def gen():
        for i in range(2):
            seen.append(current_run())
            yield str(i)

    for _ in bind_iter(gen(), "s1", "question", "user"):
        assert current_run() is None
    assert [c.run_id for c in seen] == ["s1", "s1"] and seen[0].source == "user"


def _write(tmp_path):
    (tmp_path / "ingest.log").write_text(
        '2026-10-28T10:00:00.000Z INFO  [ingest] run started run_id=a run_name="Docs 1" source=console\n'
        "2026-10-28T10:05:00.000Z ERROR [ingest] file failed run_id=a run_name=\"Docs 1\" source=console phase=Embedding\n"
        "2026-10-28T09:00:00.000Z INFO  [ingest] old line without run fields ms=5\n",
        encoding="utf-8")
    (tmp_path / "api.log").write_text(
        '2026-10-28T10:06:00.000Z WARN  [api] slow run_id=a\n'
        '2026-10-28T11:00:00.000Z INFO  [api] POST /chat run_id=s1 run_name="what is rrf" source=user\n'
        "2026-10-01T11:00:00.000Z INFO  [api] too old run_id=z\n", encoding="utf-8")


def test_runs_grouped_counted_sorted(tmp_path):
    _write(tmp_path)
    runs = list_runs("24h", now=NOW, logs_dir=tmp_path)["runs"]
    assert [r["run_id"] for r in runs] == ["s1", "a"]
    a = runs[1]
    assert a == {"run_id": "a", "run_name": "Docs 1", "source": "console", "phase": "Embedding", "areas": ["ingest", "api"], "first_time": "2026-10-28T10:00:00.000Z",
                 "last_time": "2026-10-28T10:06:00.000Z", "total": 3, "errors": 1, "warnings": 1}
    assert runs[0]["source"] == "user" and runs[0]["areas"] == ["api"] and runs[0]["phase"] == ""
    assert {r["run_id"] for r in list_runs("30d", now=NOW, logs_dir=tmp_path)["runs"]} == {"s1", "a", "z"}


def test_old_files_without_run_fields_give_no_runs(tmp_path):
    (tmp_path / "agent.log").write_text("2026-10-28T10:00:00.000Z INFO  [agent] turn session=c ms=20\n", encoding="utf-8")
    assert list_runs("7d", now=NOW, logs_dir=tmp_path) == {"runs": []}


def test_query_run_id_filters_entries(tmp_path):
    _write(tmp_path)
    r = read_entries("ingest", logs_dir=tmp_path, query="run_id:a")
    assert r["total"] == 2
    assert read_entries("api", logs_dir=tmp_path, query='run_name:"what is rrf"')["total"] == 1


def test_runs_endpoint_not_shadowed(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    monkeypatch.setenv("LOGS_DIR", str(tmp_path))
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("DB_DIR", str(tmp_path / "db"))
    from api.app import create_app

    with TestClient(create_app()) as c:
        r = c.get("/logs/runs", params={"range": "30d"})
        assert r.status_code == 200 and r.json() == {"runs": []}
        assert c.get("/logs/runs", params={"range": "1y"}).status_code == 422


def test_raw_lines_top_messages_and_run_index_carry_the_run(tmp_path):
    _write(tmp_path)
    lines = raw_lines("ingest", logs_dir=tmp_path)["lines"]
    assert [(l["run_id"], l["run_name"], l["source"]) for l in lines] == [("a", "Docs 1", "console"), ("a", "Docs 1", "console"), ("", "", "")]
    assert [l["phase"] for l in lines] == ["", "Embedding", ""]
    top = area_stats("ingest", "24h", now=NOW, logs_dir=tmp_path)["top_messages"]
    assert {t["text"]: t["run_id"] for t in top} == {"run started": "a", "file failed": "a", "old line without run fields": ""}
    assert run_index(tmp_path)["s1"] == {"run_name": "what is rrf", "source": "user"} and run_index(tmp_path)["a"]["run_name"] == "Docs 1"


def test_errors_by_code_carry_the_last_run(tmp_path):
    from core.analytics._common import load_entries

    _write(tmp_path)
    r = errors.errors_report(load_entries(("ingest", "api"), None, None, tmp_path), [{"run_id": "r9", "file": "f", "code": "boom", "at": "2026-10-28T09:00:00+00:00"}], NOW, "24h")
    codes = {(c["area"], c["code"]): c for c in r["by_code"]}
    assert (codes[("ingest", "file failed")]["run_id"], codes[("ingest", "file failed")]["run_name"]) == ("a", "Docs 1")
    assert codes[("ingest", "boom")]["run_id"] == "r9" and codes[("ingest", "boom")]["run_name"] == ""


def test_new_lines_carry_the_phase_of_the_step_that_wrote_them(logs_dir):
    with run_context("r1", "Docs", "console"):
        log_event(get_logger("ingest"), "INFO", "stage done", file="a.md", stage="chunking")
        log_event(get_logger("ingest"), "INFO", "embedding batch", done=1)
        log_event(get_logger("ingest"), "INFO", "run started")
        log_event(get_logger("retrieval"), "INFO", "search")
        log_event(get_logger("api"), "INFO", "access", phase="Custom")
    log_event(get_logger("retrieval"), "INFO", "no run")
    phases = [parse_line(l)["fields"].get("phase", "") for l in _lines(logs_dir, "ingest") + _lines(logs_dir, "retrieval") + _lines(logs_dir, "api")]
    assert phases[:3] == ["Chunking", "Embedding", ""] and phases[3] == "Retrieval" and phases[4] == "" and phases[5] == "Custom"


def _pool_logs(logs_dir, submit):
    """One line per area written from a pool thread; `submit` starts the thread work (plain or in context)."""
    def write(area):
        log_event(get_logger(area), "INFO", "from a worker", n=1)

    with ThreadPoolExecutor(max_workers=2) as pool:
        for f in [submit(pool, write, a) for a in ("retrieval", "agent", "guards", "api")]:
            f.result()


def test_work_a_run_fans_out_to_threads_carries_the_run_in_every_area(logs_dir):
    with run_context("run-x", "New Run", "console"):
        _pool_logs(logs_dir, submit_in_context)
    for area in ("retrieval", "agent", "guards", "api"):
        e = read_entries(area, logs_dir=logs_dir)["entries"][0]
        assert (e["fields"]["run_id"], e["fields"]["run_name"], e["fields"]["source"]) == ("run-x", "New Run", "console")
    assert read_entries("agent", logs_dir=logs_dir)["entries"][0]["fields"]["phase"] == "Agent"
    assert read_entries("api", logs_dir=logs_dir)["entries"][0]["fields"].get("phase") is None


def test_plain_pool_submit_loses_the_run_and_lines_outside_a_run_have_none(logs_dir):
    with run_context("run-x", "New Run", "console"):
        _pool_logs(logs_dir, lambda pool, fn, a: pool.submit(fn, a))  # what the code did before
    _pool_logs(logs_dir, submit_in_context)  # no run set: still none
    for area in ("retrieval", "agent", "guards", "api"):
        for e in read_entries(area, logs_dir=logs_dir)["entries"]:
            assert "run_id" not in e["fields"] and "source" not in e["fields"]


def test_retrieval_search_in_threads_carries_the_run(logs_dir, tmp_path):
    from langchain_core.documents import Document
    from langchain_core.embeddings import DeterministicFakeEmbedding

    from core.retrieval import Stores, search
    from core.storage import ChromaVectorStore, SQLiteKeywordStore

    vec = ChromaVectorStore(DeterministicFakeEmbedding(size=32), tmp_path / "chroma", "run_chain")
    vec.upsert_documents([Document(page_content="Rate limits: 120 requests per minute.", metadata={"source": "l.md", "location": "document"})], ["d:0"])
    kw = SQLiteKeywordStore(tmp_path / "kw.sqlite")
    kw.upsert(["d:0"], ["Rate limits: 120 requests per minute."], [{"source": "l.md", "location": "document"}])
    try:
        with run_context("run-y", "New Run", "console"):
            search("rate limits", ["hybrid"], 3, None, stores=Stores(vec, kw))
        search("rate limits", ["hybrid"], 3, None, stores=Stores(vec, kw))
    finally:
        kw.close()
    lines = _lines(logs_dir, "retrieval")
    assert len(lines) == 2 and "run_id=run-y" in lines[0] and "phase=Retrieval" in lines[0] and "run_id" not in lines[1]


def test_bind_iter_closing_lines_carry_the_run_when_the_client_leaves(logs_dir):
    def gen():
        try:
            yield "a"
            yield "b"
        finally:
            log_event(get_logger("api"), "INFO", "POST /chat")

    it = bind_iter(gen(), "s9", "Search", "user")
    next(it)
    it.close()
    assert "run_id=s9" in _lines(logs_dir, "api")[0] and 'source=user' in _lines(logs_dir, "api")[0]
