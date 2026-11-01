
import pytest
from fastapi.testclient import TestClient
from langchain_core.documents import Document
from langchain_core.embeddings import DeterministicFakeEmbedding

from core.config import get_settings
from core.storage import ChromaVectorStore, SQLiteKeywordStore, SQLiteRecordStore

CHUNK = "POST /v2/checkout\nsummary: Pay for the cart and create the order."
META = {"source": "api.json", "location": "paths./v2/checkout", "method": "POST", "team": "orders"}


@pytest.fixture
def client(tmp_data_dir, monkeypatch):
    db = tmp_data_dir / "db"
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    monkeypatch.setenv("MIN_SIMILARITY", "0")  # fake vectors are random: do not call hits weak
    monkeypatch.setenv("DATA_DIR", str(tmp_data_dir))
    monkeypatch.setenv("DB_DIR", str(db))
    monkeypatch.setenv("FAILED_DIR", str(tmp_data_dir / "failed"))
    monkeypatch.setenv("LOGS_DIR", str(tmp_data_dir / "logs"))
    monkeypatch.setenv("RAW_DIR", str(tmp_data_dir / "raw"))
    vec = ChromaVectorStore(DeterministicFakeEmbedding(size=256), db / "chroma", "chunks_fake")
    vec.upsert_documents([Document(page_content=CHUNK, metadata=META)], ["api:0"])
    kw = SQLiteKeywordStore(db / "keywords_fake.sqlite")
    kw.upsert(["api:0"], [CHUNK], [META])
    kw.close()
    rec = SQLiteRecordStore(db / "records_fake.sqlite")
    rec.insert("ingest_runs", {"run_id": "r1", "name": "n", "started_at": "2026-01-01T00:00:00.000Z", "files": 1,
                               "chunks": 1, "failed": 1, "status": "done"})
    folder = tmp_data_dir / "failed" / "r1" / "bad.json"
    folder.mkdir(parents=True)
    (folder / "error.json").write_text('{"code": "parse_failed"}')
    rec.insert("ingest_errors", {"run_id": "r1", "file": "bad.json", "code": "parse_failed", "message": "oops",
                                 "at": "2026-01-01T00:00:01.000Z", "failed_dir": "failed/r1/bad.json",
                                 "stage": "loading"})
    rec.close()
    (tmp_data_dir / "secret.txt").write_text("top secret")
    from api.app import create_app

    with TestClient(create_app(), raise_server_exceptions=False) as c:
        yield c


def test_health(client):
    assert client.get("/health").json() == {"status": "ok"}


def test_config(client):
    body = client.get("/retrieval/config").json()
    assert set(body) == {"modes", "default_mode", "k", "fusion_weight", "prices", "models", "eval_defaults"}
    prices = body.pop("prices")
    models = body.pop("models")
    defaults = body.pop("eval_defaults")
    assert set(defaults) == {"answer", "judge"} and set(defaults["answer"]) == {"model", "backup", "effort"}
    assert body == {"modes": ["semantic", "keyword", "hybrid"], "default_mode": "hybrid", "k": 8, "fusion_weight": 0.5}
    assert prices["unit"] == "usd_per_1m_tokens"
    assert {"chat_in", "chat_out", "judge_in", "judge_out", "chat_model"} <= prices.keys()
    from core.llm.registry import MODELS, price

    s = get_settings()
    assert (prices["chat_in"], prices["chat_out"]) == price(s.chat_model)
    assert (prices["judge_in"], prices["judge_out"]) == price(s.llm_eval_judge_model)
    assert models == prices["models"] and [m["id"] for m in models] == [*(m.id for m in MODELS), "jev"]
    assert models[0] == {"id": "openai/gpt-5-mini", "label": "GPT-5 mini", "price_in": 0.25, "price_out": 2.0}


def test_config_prices_for_profile_id(client):
    assert client.get("/retrieval/config", params={"profile_id": "default"}).json()["prices"]["unit"] == "usd_per_1m_tokens"
    assert client.get("/retrieval/config", params={"profile_id": "zzz"}).status_code == 404


def test_search_default_and_modes(client):
    r = client.post("/retrieval/search", json={"query": "POST /v2/checkout"})
    assert r.status_code == 200 and r.json()["modes"] == ["hybrid"]
    r = client.post("/retrieval/search", json={"query": "POST /v2/checkout", "modes": ["semantic", "keyword", "hybrid"],
                                               "k": 3, "filters": {"team": "orders"}})
    body = r.json()
    assert body["hits"]["keyword"][0]["id"] == "api:0"
    assert body["summary"]["hits_per_mode"]["keyword"] == 1
    assert body["overlap"] == ["api:0"]


@pytest.mark.parametrize("body", [
    {"query": ""}, {"query": "x" * 501}, {"query": "x", "k": 0}, {"query": "x", "k": 51},
    {"query": "x", "modes": ["fuzzy"]}, {"query": "x", "filters": {"color": "red"}},
])
def test_search_validation_422(client, body):
    r = client.post("/retrieval/search", json=body)
    assert r.status_code == 422 and "detail" in r.json()


def test_disabled_mode_is_422(client, monkeypatch):
    monkeypatch.setenv("RETRIEVAL_MODES", "semantic")
    r = client.post("/retrieval/search", json={"query": "x", "modes": ["keyword"]})
    assert r.status_code == 422 and "not enabled" in r.json()["detail"]


def test_unexpected_error_is_readable_json(client):
    class Broken:
        def similarity_search(self, *a, **kw):
            raise RuntimeError("secret internal detail at /Users/x/y.py")

    client.app.state.stores.vector = Broken()
    r = client.post("/retrieval/search", json={"query": "x"})
    assert r.status_code == 500 and "Traceback" not in r.text and "/Users" not in r.text and r.json()["detail"]


def test_ingest_runs_and_failed(client):
    assert client.get("/ingest/runs").json()[0]["run_id"] == "r1"
    err = client.get("/ingest/failed").json()["errors"][0]
    assert err["failed_dir"] == "failed/r1/bad.json" and err["stage"] == "loading"
    assert err["files"] == ["failed/r1/bad.json/error.json"]
    assert err["run_name"] == "" and err["source"] == ""  # no log line names run r1
    body = client.get("/ingest/failed").json()
    assert set(body) == {"errors", "flags"} and body["flags"] == []


def test_failed_file_served_and_traversal_blocked(client):
    ok = client.get("/ingest/failed/file", params={"path": "failed/r1/bad.json/error.json"})
    assert ok.status_code == 200 and "parse_failed" in ok.text
    for bad in ["secret.txt", "failed/../secret.txt", "../secret.txt", "failed/r1/../../secret.txt",
                "/etc/passwd", "failed/r1/bad.json", "failed/%00x"]:
        assert client.get("/ingest/failed/file", params={"path": bad}).status_code == 404, bad


def test_cors(client):
    r = client.get("/health", headers={"Origin": "http://localhost:5173"})
    assert r.headers["access-control-allow-origin"] == "http://localhost:5173"


# -- feeds and raw store -------------------------------------------------------------------------

LOG = (
    '2026-01-01T00:00:00.000Z INFO  [ingest] run started run_id=r2 name=n files=3\n'
    '2026-01-01T00:00:00.100Z INFO  [ingest] stage done run_id=r2 file=a.md stage=saving ms=3\n'
    '2026-01-01T00:00:00.200Z INFO  [ingest] file done run_id=r2 file=a.md chunks=2 ms=9\n'
    '2026-01-01T00:00:00.300Z ERROR [ingest] file failed run_id=r2 file=bad.json stage=loading code=parse_failed ms=1\n'
    '2026-01-01T00:00:00.400Z INFO  [ingest] file done run_id=r2 file="my doc.md" chunks=1 ms=9\n'
    '2026-01-01T00:00:00.500Z INFO  [ingest] file done run_id=r1 file=a.md chunks=1 ms=9\n'
)


@pytest.fixture
def feeds_client(tmp_data_dir, monkeypatch):
    db = tmp_data_dir / "db"
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    monkeypatch.setenv("DATA_DIR", str(tmp_data_dir))
    monkeypatch.setenv("DB_DIR", str(db))
    monkeypatch.setenv("LOGS_DIR", str(tmp_data_dir / "logs"))
    monkeypatch.setenv("RAW_DIR", str(tmp_data_dir / "raw"))
    monkeypatch.setenv("FAILED_DIR", str(tmp_data_dir / "failed"))
    (tmp_data_dir / "logs").mkdir()
    (tmp_data_dir / "logs" / "ingest.log").write_text(LOG)
    rec = SQLiteRecordStore(db / "records_fake.sqlite")

    def stage(run, file, stage_name="saving", status="done", done=0, message=""):
        rec.upsert("ingest_stages", {"run_id": run, "file": file, "stage": stage_name, "status": status,
                                     "done": done, "total": done, "message": message, "updated_at": "x"})

    rec.insert("ingest_runs", {"run_id": "r1", "name": "old", "started_at": "2026-01-01T00:00:00.000Z",
                               "files": 1, "chunks": 1, "failed": 0, "status": "done"})
    stage("r1", "a.md", "chunking", done=1)
    rec.insert("ingest_runs", {"run_id": "r2", "name": "new", "started_at": "2026-01-02T00:00:00.000Z",
                               "files": 3, "chunks": 3, "failed": 1, "status": "done"})
    stage("r2", "a.md", "chunking", done=2)
    stage("r2", "my doc.md", "chunking", done=1)
    stage("r2", "bad.json", "loading", status="failed")
    rec.insert("ingest_errors", {"run_id": "r2", "file": "bad.json", "code": "parse_failed", "message": "oops",
                                 "at": "2026-01-02T00:00:01.000Z", "failed_dir": "failed/r2/bad.json",
                                 "stage": "loading"})
    rec.insert("ingest_flags", {"run_id": "r2", "file": "my doc.md", "chunk_index": 0, "location": "x",
                                "rule": "instruction_override", "excerpt": "e", "at": "2026-01-02T00:00:01.000Z"})
    rec.close()
    for rel, text in [("raw/r2/a.md", "# A"), ("raw/r2/my_doc.md", "doc"), ("raw/r1/a.md", "old"),
                      ("raw/r2/page.html", "<script>alert(1)</script>"),
                      ("failed/r2/bad.json/original.json", "{"), ("failed/r2/my_doc.md/flagged.json", "{}")]:
        f = tmp_data_dir / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(text)
    (tmp_data_dir / "secret.txt").write_text("top secret")
    from api.app import create_app

    with TestClient(create_app(), raise_server_exceptions=False) as c:
        yield c


def test_feeds_shape_newest_first_and_category(feeds_client):
    feeds = feeds_client.get("/ingest/feeds").json()
    assert [f["run_id"] for f in feeds] == ["r2", "r1"]
    f = feeds[0]
    assert f["category"] == "file" and f["status"] == "done" and f["started_at"] == "2026-01-02T00:00:00.000Z"
    assert (f["files_count"], f["chunks"], f["failed"]) == (3, 3, 1)
    by = {x["name"]: x for x in f["files"]}
    assert [x["name"] for x in f["files"]] == ["bad.json", "my doc.md", "a.md"]  # failed, flagged, indexed
    assert all(x["category"] == "file" for x in f["files"])
    assert by["a.md"] == {"name": "a.md", "category": "file", "status": "indexed", "chunks": 2, "error": None,
                          "raw_path": "raw/r2/a.md", "failed_dir": None, "log_line": 3}
    assert by["bad.json"]["status"] == "failed" and by["bad.json"]["chunks"] == 0
    assert by["bad.json"]["error"] == {"stage": "loading", "code": "parse_failed", "message": "oops"}
    assert by["bad.json"]["raw_path"] is None and by["bad.json"]["failed_dir"] == "failed/r2/bad.json"
    assert by["my doc.md"]["status"] == "flagged" and by["my doc.md"]["error"] is None
    assert by["my doc.md"]["raw_path"] == "raw/r2/my_doc.md"
    assert by["my doc.md"]["failed_dir"] == "failed/r2/my_doc.md"


def test_flags_endpoint_lists_flagged_chunks(feeds_client):
    r = feeds_client.get("/ingest/flags")
    assert r.status_code == 200
    assert r.json() == [{"file": "my doc.md", "chunk_index": 0, "location": "x", "rule": "instruction_override",
                         "excerpt": "e", "run_id": "r2"}]


def test_feeds_log_line_lookup(feeds_client):
    by = {x["name"]: x for x in feeds_client.get("/ingest/feeds").json()[0]["files"]}
    assert by["a.md"]["log_line"] == 3  # not the "stage done" line, not run r1's line
    assert by["bad.json"]["log_line"] == 4
    assert by["my doc.md"]["log_line"] == 5  # quoted value
    old = feeds_client.get("/ingest/feeds").json()[1]["files"][0]
    assert old["log_line"] == 6


def test_feeds_log_line_null_without_log(feeds_client, tmp_data_dir):
    (tmp_data_dir / "logs" / "ingest.log").unlink()
    files = feeds_client.get("/ingest/feeds").json()[0]["files"]
    assert all(x["log_line"] is None for x in files)


def test_feeds_pagination(feeds_client):
    assert [f["run_id"] for f in feeds_client.get("/ingest/feeds", params={"limit": 1}).json()] == ["r2"]
    assert [f["run_id"] for f in feeds_client.get("/ingest/feeds", params={"limit": 1, "offset": 1}).json()] == ["r1"]
    assert feeds_client.get("/ingest/feeds", params={"offset": 5}).json() == []
    f = feeds_client.get("/ingest/feeds", params={"files_limit": 2}).json()[0]
    assert f["files_count"] == 3 and len(f["files"]) == 2
    assert feeds_client.get("/ingest/feeds", params={"limit": 0}).status_code == 422
    assert feeds_client.get("/ingest/feeds", params={"offset": -1}).status_code == 422


def test_raw_file_served_and_traversal_blocked(feeds_client):
    ok = feeds_client.get("/ingest/raw/file", params={"path": "raw/r2/a.md"})
    assert ok.status_code == 200 and ok.text == "# A" and ok.headers["x-content-type-options"] == "nosniff"
    for bad in ["secret.txt", "raw/../secret.txt", "../secret.txt", "raw/r2/../../secret.txt", "/etc/passwd",
                "raw/r2", "failed/r2/bad.json/original.json", "raw/%00x"]:
        assert feeds_client.get("/ingest/raw/file", params={"path": bad}).status_code == 404, bad


def test_raw_file_unsafe_type_is_octet_stream(feeds_client):
    r = feeds_client.get("/ingest/raw/file", params={"path": "raw/r2/page.html"})
    assert r.headers["content-type"].startswith("application/octet-stream")
    assert r.headers["x-content-type-options"] == "nosniff"
