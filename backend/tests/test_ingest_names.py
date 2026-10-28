"""Raw and quarantine file names are one per source; re-index stages the right bytes (risk review #13)."""

import hashlib

import pytest

from core.config import get_settings
from core.ingest.catalog import find_original
from core.ingest.loaders._common import make_doc_id
from core.ingest.quarantine import legacy_safe_name, name_variants, safe_name
from core.ingest.raw_store import existing_raw, raw_path

CLASHES = [("My Notes.md", "My_Notes.md"), ("a/b.md", "a__b.md"), ("x y.md", "x?y.md")]


@pytest.mark.parametrize("a,b", CLASHES)
def test_names_that_used_to_collide_differ(a, b):
    assert legacy_safe_name(a) == legacy_safe_name(b) or a == "x y.md"
    assert safe_name(a) != safe_name(b)
    assert safe_name(a).endswith(".md") and "/" not in safe_name(a)


def test_plain_names_stay_readable_and_old_name_is_still_a_variant():
    assert safe_name("orders.md") == "orders.md"
    assert name_variants("my doc.md") == [safe_name("my doc.md"), "my_doc.md"]
    assert name_variants("orders.md") == ["orders.md"]


@pytest.fixture
def dirs(tmp_data_dir, monkeypatch):
    for key, sub in (("FAILED_DIR", "failed"), ("RAW_DIR", "raw")):
        monkeypatch.setenv(key, str(tmp_data_dir / sub))
    monkeypatch.setenv("DATA_DIR", str(tmp_data_dir))
    return tmp_data_dir


def _put(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


def test_two_colliding_documents_keep_their_own_raw_copies(dirs):
    a, b = _put(raw_path("r1", "My Notes.md"), "AAA"), _put(raw_path("r1", "My_Notes.md"), "BBB")
    assert a != b
    assert find_original("My Notes.md", "r1").read_text() == "AAA"
    assert find_original("My_Notes.md", "r1").read_text() == "BBB"


def test_a_raw_file_saved_under_the_old_name_is_still_found(dirs):
    _put(get_settings().raw_dir / "r1" / "my_doc.md", "old")
    assert existing_raw("r1", "my doc.md").read_text() == "old"
    assert find_original("my doc.md", "r1").read_text() == "old"


def test_a_copy_of_another_version_is_not_staged(dirs):
    _put(raw_path("r1", "a.md"), "the version that was indexed")
    sha = hashlib.sha256(b"something else").hexdigest()
    assert find_original("a.md", "r1", sha256=sha) is None
    assert find_original("a.md", "r1", sha256=hashlib.sha256(b"the version that was indexed").hexdigest()) is not None


def test_a_failed_document_prefers_the_copy_that_failed(dirs):
    _put(raw_path("r1", "a.md"), "old good version")
    _put(get_settings().failed_dir / "r2" / safe_name("a.md") / "original.md", "new broken version")
    assert find_original("a.md", "r2", failed=True).read_text() == "new broken version"
    assert find_original("a.md", "r1", failed=False).read_text() == "old good version"


def test_reindex_stages_each_documents_own_bytes(dirs):
    from core.ingest.reindex import discard_jobs, plan_reindex
    from core.storage import SQLiteRecordStore

    rec = SQLiteRecordStore(dirs / "records.sqlite")
    for name, text in (("My Notes.md", "AAA"), ("My_Notes.md", "BBB")):
        _put(raw_path("r1", name), text)
        rec.insert("documents", {"doc_id": make_doc_id(name), "source": name, "last_run_id": "r1", "status": "indexed",
                                 "sha256": hashlib.sha256(text.encode()).hexdigest()})
    plan = plan_reindex(rec, None, None)
    staged = {p.name: p.read_text() for j in plan.jobs for p in j.paths}
    assert staged == {"My Notes.md": "AAA", "My_Notes.md": "BBB"}
    discard_jobs(plan.jobs)
    rec.close()
