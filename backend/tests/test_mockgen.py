import hashlib
import json
from io import BytesIO

import pytest
from fastapi.testclient import TestClient

from mockgen import FOLDER_RE, generate
from mockgen.cases import FILE_DEFECTS, FORMATS
from mockgen.generate import apis_from_postman, apis_from_swagger, list_prompts
from mockgen.pdf import corrupt_pdf, make_pdf


def _swagger(team):
    return {"openapi": "3.0.3", "info": {"title": team, "version": "1"},
            "paths": {f"/{team}/items": {"get": {"summary": "List the items of the team"}, "post": {"summary": "Create the item"}},
                      f"/{team}/items/{{id}}": {"get": {"summary": "Read the item"}}}}


def fake_llm(system, instruction):
    """Replies for every requested file; no network."""
    assert "ROLE" in system
    requested = json.loads(instruction.split("REQUESTED_FILES: ")[1])
    files = []
    for r in requested:
        t, fmt = r["team"], r["format"]
        apis = [f"GET /{t}/items", f"POST /{t}/items", f"GET /{t}/items/{{id}}"]
        if fmt == "swagger_json":
            content = json.dumps(_swagger(t))
        elif fmt == "swagger_yaml":
            content = f"openapi: 3.0.3\ninfo:\n  title: {t}\n  version: '1'\npaths:\n  /{t}/items:\n    get:\n      summary: List\n  /{t}/items/{{id}}:\n    get:\n      summary: Read\n"
            apis = [f"GET /{t}/items", f"GET /{t}/items/{{id}}"]
        elif fmt == "postman":
            content = json.dumps({"info": {"name": t, "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"},
                                  "item": [{"name": "f", "item": [{"name": "l", "request": {"method": "GET", "url": {"raw": f"{{{{base}}}}/{t}/items", "path": [t, "items"]}}}]}]})
            apis = [f"GET /{t}/items"]
        elif fmt == "json":
            content = json.dumps({"team": t, "description": "This is the reference of the team and the endpoints it owns", "endpoints": apis})
        else:
            content = f"{t} documentation. The endpoints are listed here with the 3 steps of the flow. Version 2 of the API.\n" * 3
        files.append({"name": r["name"], "content": content, "apis": apis})
    return json.dumps({"files": files})


def run(chance, tmp_path, seed=1, llm=fake_llm):
    return generate(chance, llm=llm, out_root=tmp_path / "mock", seed=seed)


def files_on_disk(tmp_path, m):
    return tmp_path / "mock" / m["run"]


def test_chance_zero_has_no_defects(tmp_path):
    for seed in range(5):
        m = run(0, tmp_path, seed)
        assert m["counts"]["file_defects"] == {} and m["counts"]["content_defects"] == {}
        assert all(f["origin"] == "generated" for f in m["files"])


def test_chance_hundred_injects_every_file_defect(tmp_path):
    for seed in range(5):
        m = run(100, tmp_path, seed)
        assert set(m["counts"]["file_defects"]) == set(FILE_DEFECTS)
        assert all(v == 1 for v in m["counts"]["file_defects"].values())
        assert m["counts"]["duplicates"]["exact"] >= 1 and m["counts"]["duplicates"]["near"] == 1


def test_at_least_four_formats_and_every_team_called(tmp_path):
    calls = []

    def llm(system, instruction):
        calls.append(instruction)
        return fake_llm(system, instruction)

    for seed in range(8):
        calls.clear()
        m = run(0, tmp_path, seed, llm)
        assert len(m["counts"]["by_format"]) >= 4 and set(m["counts"]["by_format"]) <= set(FORMATS)
        assert len(calls) <= 6


def test_expected_matches_real_files(tmp_path):
    m = run(100, tmp_path, 3)
    folder = files_on_disk(tmp_path, m)
    on_disk = sorted(p.name for p in folder.iterdir() if p.name not in ("EXPECTED.txt", "manifest.json"))
    assert on_disk == sorted(f["name"] for f in m["files"]) and len(on_disk) == m["counts"]["files"]
    for f in m["files"]:
        data = (folder / f["name"]).read_bytes()
        assert len(data) == f["bytes"] and hashlib.sha256(data).hexdigest() == f["sha256"]
    # exact duplicates counted from the bytes
    seen, extra = set(), 0
    for f in m["files"]:
        data = (folder / f["name"]).read_bytes()
        if data:
            extra += hashlib.sha256(data).hexdigest() in seen
            seen.add(hashlib.sha256(data).hexdigest())
    assert extra == m["counts"]["duplicates"]["exact"]
    # apis: distinct method+path of the original files, recounted from the fake's endpoints
    expect = set()
    for f in m["files"]:
        if f["origin"] != "generated":
            continue
        t = f["team"]
        expect |= {"swagger_yaml": {f"GET /{t}/items", f"GET /{t}/items/{{}}"}, "postman": {f"GET /{t}/items"}}.get(
            f["kind"], {f"GET /{t}/items", f"POST /{t}/items", f"GET /{t}/items/{{}}"})
    assert m["counts"]["apis"] == len(expect)
    text = (folder / "EXPECTED.txt").read_text()
    assert f"files: {m['counts']['files']}" in text and f"apis (distinct method+path, original files only): {m['counts']['apis']}" in text
    for k, v in m["counts"]["by_format"].items():
        assert f"  {k}: {v}\n" in text
    for k, v in m["counts"]["file_defects"].items():
        assert f"  {k}: {v}\n" in text
    assert json.loads((folder / "manifest.json").read_text())["counts"] == m["counts"]


def _breaking_llm(bad_calls, calls):
    """Wraps fake_llm: the first `bad_calls` calls of each team return every JSON/YAML file broken."""
    def llm(system, instruction):
        team = instruction.split("documentation of the ")[1].split(" team")[0]
        calls[team] = calls.get(team, 0) + 1
        reply = json.loads(fake_llm(system, instruction))
        if calls[team] <= bad_calls:
            for f in reply["files"]:
                if f["name"].endswith((".json", ".yaml")):
                    f["content"] += "\n  - broken: [unclosed\n\t: bad\n" if f["name"].endswith(".yaml") else " {truncated"
        return json.dumps(reply)
    return llm


def _seeds_with_structured(tmp_path):
    for seed in range(12):
        m = run(0, tmp_path, seed)
        if any(f["kind"] in ("json", "swagger_json", "postman", "swagger_yaml") for f in m["files"]):
            yield seed


def test_invalid_json_once_is_retried_without_defect(tmp_path):
    for seed in _seeds_with_structured(tmp_path):
        calls = {}
        m = run(0, tmp_path, seed, _breaking_llm(1, calls))
        assert m["counts"]["unintended_defects"] == {} and max(calls.values()) == 2
        assert "unintended defects" not in (files_on_disk(tmp_path, m) / "EXPECTED.txt").read_text()
        return
    pytest.fail("no seed with a structured file")


def test_invalid_twice_is_listed_and_excluded(tmp_path):
    for seed in _seeds_with_structured(tmp_path):
        calls = {}
        m = run(100, tmp_path, seed, _breaking_llm(2, calls))
        folder = files_on_disk(tmp_path, m)
        bad = {f["name"] for f in m["files"] if f["unintended"]}
        assert bad and max(calls.values()) == 2
        listed = {n for names in m["counts"]["unintended_defects"].values() for n in names}
        assert listed == bad and all(f["origin"] == "generated" for f in m["files"] if f["unintended"])
        text = (folder / "EXPECTED.txt").read_text()
        assert "unintended defects (model output invalid, not injected)" in text
        for k, names in m["counts"]["unintended_defects"].items():
            assert f"  {k}: {len(names)}\n" in text and all(f"    {n}\n" in text for n in names)
        # kept on disk and counted in the file counts
        on_disk = {p.name for p in folder.iterdir()}
        assert bad <= on_disk and m["counts"]["files"] == len(m["files"])
        # never the source of a file-level defect
        assert all(f["source"] not in bad for f in m["files"] if f["origin"] == "defect")
        # not in the API count: only the valid original files contribute
        expect = set()
        for f in m["files"]:
            if f["origin"] != "generated" or f["unintended"]:
                continue
            t = f["team"]
            expect |= {"swagger_yaml": {f"GET /{t}/items", f"GET /{t}/items/{{}}"}, "postman": {f"GET /{t}/items"}}.get(
                f["kind"], {f"GET /{t}/items", f"POST /{t}/items", f"GET /{t}/items/{{}}"})
        assert m["counts"]["apis"] == len(expect)
        assert json.loads((folder / "manifest.json").read_text())["counts"] == m["counts"]
        return
    pytest.fail("no seed with a structured file")


def test_defect_files_are_really_defective(tmp_path):
    m = run(100, tmp_path, 4)
    folder = files_on_disk(tmp_path, m)
    by = {f["defect"]: f for f in m["files"] if f["defect"]}
    with pytest.raises(ValueError):
        json.loads((folder / by["truncated_json"]["name"]).read_text())
    assert (folder / by["empty_file"]["name"]).read_bytes() == b""
    with pytest.raises(UnicodeDecodeError):
        (folder / by["wrong_encoding"]["name"]).read_bytes().decode("utf-8")
    import yaml

    with pytest.raises(yaml.YAMLError):
        yaml.safe_load((folder / by["invalid_yaml"]["name"]).read_text())
    from pypdf import PdfReader

    with pytest.raises(Exception):  # noqa: B017
        PdfReader(BytesIO((folder / by["corrupt_pdf"]["name"]).read_bytes()), strict=True).pages[0].extract_text()
    assert len((folder / by["tiny_fragment"]["name"]).read_bytes()) < 100


def test_pdf_writer_has_text_layer():
    from pypdf import PdfReader

    pdf = make_pdf("Payments (v2) \\ docs\n" + "line of text\n" * 120)
    reader = PdfReader(BytesIO(pdf), strict=True)
    assert len(reader.pages) == 3 and "Payments (v2)" in reader.pages[0].extract_text()
    assert corrupt_pdf(pdf) != pdf


def test_supported_flags_and_yaml_skipped(tmp_path):
    m = run(0, tmp_path, 7)
    for f in m["files"]:
        assert f["supported"] == (f["name"].rsplit(".", 1)[-1] in ("txt", "md", "json", "tex", "pdf"))
    assert m["counts"]["skipped_by_importer"] == sorted(f["name"] for f in m["files"] if not f["supported"])


def test_parsers():
    assert apis_from_swagger(json.dumps(_swagger("a")), False) == {"GET /a/items", "POST /a/items", "GET /a/items/{}"}
    pm = {"item": [{"item": [{"request": {"method": "post", "url": "{{base}}/x/:id?y=1"}}]}]}
    assert apis_from_postman(json.dumps(pm)) == {"POST /x/{}"}
    assert apis_from_swagger("{broken", False) is None


def test_failed_team_is_reported_not_fatal(tmp_path):
    def llm(system, instruction):
        if "Payments team" in instruction:
            return "not json"
        return fake_llm(system, instruction)

    m = run(0, tmp_path, 2, llm)
    assert any(e.startswith("payments:") for e in m["errors"]) and m["counts"]["files"] > 0
    with pytest.raises(RuntimeError):
        run(0, tmp_path, 2, lambda s, i: "nope")


def test_prompt_file_saved_verbatim():
    names = [p.name for p in list_prompts()]
    assert "messy-corpus.md" in names
    text = next(p for p in list_prompts() if p.name == "messy-corpus.md").read_text()
    assert text.startswith("ROLE\nYou are a test-data generator") and text.rstrip().endswith("the files must look natural")


# ---- router ----

@pytest.fixture
def client(tmp_data_dir, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_data_dir))
    monkeypatch.setenv("RETRIEVAL_FAKE", "1")
    from api.app import create_app

    app = create_app()
    app.state.mock_llm = fake_llm
    with TestClient(app, raise_server_exceptions=False) as c:
        yield c


def test_post_mock_and_get_file(client):
    assert client.post("/ingest/mock", json={"buggy_chance": 101}).status_code == 422
    assert client.post("/ingest/mock", json={"buggy_chance": -1}).status_code == 422
    assert client.post("/ingest/mock", json={}).status_code == 422
    r = client.post("/ingest/mock", json={"buggy_chance": 100})
    assert r.status_code == 200, r.text
    body = r.json()
    ts = body["folder"].rsplit("/", 1)[1]
    assert FOLDER_RE.fullmatch(ts) and body["folder"].endswith(f"mock/{ts}") and body["expected"] == "EXPECTED.txt"
    assert body["prompt"] == "messy-corpus.md" and body["counts"]["files"] == len(body["files"])
    for f in body["files"]:
        assert f["supported"] == (f["name"].rsplit(".", 1)[-1] in ("txt", "md", "json", "tex", "pdf"))
    got = client.get("/ingest/mock/file", params={"folder": ts, "name": "EXPECTED.txt"})
    assert got.status_code == 200 and got.content.startswith(b"EXPECTED")
    empty = next(f["name"] for f in body["files"] if f["name"].startswith("notes-empty"))
    assert client.get("/ingest/mock/file", params={"folder": ts, "name": empty}).content == b""


@pytest.mark.parametrize("folder,name", [
    ("../db", "x"), ("20260101-000000/..", "x"), ("..", "EXPECTED.txt"), ("2026", "EXPECTED.txt"),
    ("20260101-000000", "../manifest.json"), ("20260101-000000", "/etc/passwd"), ("20260101-000000", ".."),
    ("20260101-000000", "a\\b"), ("20260101-000000", "sub/EXPECTED.txt"),
])
def test_traversal_rejected(client, folder, name):
    assert client.get("/ingest/mock/file", params={"folder": folder, "name": name}).status_code in (404, 422)


def test_missing_file_is_404(client):
    assert client.get("/ingest/mock/file", params={"folder": "20260101-000000", "name": "nope.txt"}).status_code == 404


def test_open_folder(client):
    opened = []
    client.app.state.folder_opener = opened.append
    ts = client.post("/ingest/mock", json={"buggy_chance": 0}).json()["folder"].rsplit("/", 1)[1]
    assert client.post("/ingest/mock/open", json={"folder": ts}).json() == {"opened": True}
    assert len(opened) == 1 and opened[0].name == ts
    assert client.post("/ingest/mock/open", json={"folder": "20260101-000000"}).status_code == 404
    for bad in ("../db", "..", "2026", "a/b"):
        assert client.post("/ingest/mock/open", json={"folder": bad}).status_code == 422
    assert len(opened) == 1
