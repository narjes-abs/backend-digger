import json

import pytest

from core.eval.compare import compare, status_for
from core.eval.retrieval_metrics import retrieval_metrics, retrieved_api_keys
from core.eval.testset import STARTER_SET, load_testset, save_testset, write_starter_set


def test_retrieval_metrics_hit_recall_mrr():
    m = retrieval_metrics(["GET /a", "POST /b", None, "POST /c"], ["POST /b", "POST /c", "GET /z"])
    assert m["hit_at_k"] == 1.0
    assert m["recall_at_k"] == pytest.approx(2 / 3)
    assert m["mrr"] == 0.5


def test_retrieval_metrics_miss_and_nothing_expected():
    assert retrieval_metrics(["GET /a"], ["POST /b"]) == {"hit_at_k": 0.0, "recall_at_k": 0.0, "mrr": 0.0}
    assert retrieval_metrics(["GET /a"], []) == {"hit_at_k": None, "recall_at_k": None, "mrr": None}


def test_retrieved_api_keys_dedupes_and_skips_missing():
    assert retrieved_api_keys(["a", None, "a", "b"]) == ["a", "b"]


def test_testset_roundtrip_and_validation(tmp_path):
    path = tmp_path / "eval" / "testset.json"
    assert load_testset(path) == []
    save_testset([{"id": "q1", "question": "Why?"}], path)
    got = load_testset(path)
    assert got[0].expected_apis == [] and got[0].expected_tool is None and got[0].tags == []
    with pytest.raises(ValueError, match="duplicate"):
        save_testset([{"id": "q1", "question": "a"}, {"id": "q1", "question": "b"}], path)
    with pytest.raises(ValueError):
        save_testset([{"id": "q2", "question": "  "}], path)
    assert json.loads(path.read_text())[0]["id"] == "q1"  # failed saves leave the file intact


def test_starter_set_is_valid_and_has_a_no_answer_case(tmp_path):
    path = write_starter_set(tmp_path / "t.json")
    items = load_testset(path)
    assert len(items) == len(STARTER_SET) >= 10
    no = [i for i in items if "no-answer" in i.tags]
    assert len(no) == 1 and no[0].expected_apis == [] and no[0].reference == "Not in the knowledge base."
    assert write_starter_set(path) == path  # does not overwrite


def test_status_thresholds():
    assert status_for("faithfulness", 0.8) == "good"
    assert status_for("faithfulness", 0.7) == "warn"
    assert status_for("faithfulness", 0.59) == "bad"
    assert status_for("hit_at_k", 0.5) == "bad"
    assert status_for("context_recall", 0.69) == "warn"
    assert status_for("mrr", None) is None


def _run(rid, retr, ragas, rows=()):
    return {"run_id": rid, "label": rid, "config": {}, "summary": {"retrieval": retr, "ragas": ragas}, "rows": list(rows)}


def test_compare_metrics_flipped_and_verdict():
    a = _run("a", {"hit_at_k": 0.8, "recall_at_k": 0.8, "mrr": 0.5},
             {"faithfulness": 0.9, "answer_relevancy": None, "context_precision": 0.6, "context_recall": 0.5},
             [{"question_id": "q1", "metrics": {"context_recall": 0.5, "faithfulness": 0.9}}])
    b = _run("b", {"hit_at_k": 0.8, "recall_at_k": 0.9, "mrr": 0.6},
             {"faithfulness": 0.85, "answer_relevancy": None, "context_precision": 0.7, "context_recall": 0.68},
             [{"question_id": "q1", "metrics": {"context_recall": 0.9, "faithfulness": 0.88}}])
    out = compare(a, b)
    by = {m["name"]: m for m in out["metrics"]}
    assert "answer_relevancy" not in by  # null on both sides: not listed
    assert by["hit_at_k"]["better"] == "tie" and by["hit_at_k"]["delta"] == 0
    assert by["faithfulness"]["better"] == "a" and by["context_recall"]["better"] == "b"
    assert out["flipped"] == [{"question_id": "q1", "metric": "context_recall", "a": 0.5, "b": 0.9}]
    assert out["verdict"] == "B wins 4 of 6 metrics; biggest gain context_recall +0.18"


def test_compare_with_null_side_is_tie():
    out = compare(_run("a", {"hit_at_k": None}, {}), _run("b", {"hit_at_k": 0.5}, {}))
    m = out["metrics"][0]
    assert m["delta"] is None and m["better"] == "tie"
    assert "Nothing to compare" in out["verdict"]


def test_retrieval_metrics_apis_mentioned_and_sources():
    chunks = [
        {"api_key": None, "apis_mentioned": "GET /a,POST /b", "source": "x.md"},
        {"api_key": "POST /c", "apis_mentioned": None, "source": "webhooks.md"},
    ]
    m = retrieval_metrics(chunks, ["POST /b", "POST /c"])
    assert m == {"hit_at_k": 1.0, "recall_at_k": 1.0, "mrr": 1.0}
    m = retrieval_metrics(chunks, [], ["webhooks.md", "other.md"])
    assert m == {"hit_at_k": 1.0, "recall_at_k": 0.5, "mrr": 0.5}
    m = retrieval_metrics(chunks, ["GET /z"], ["webhooks.md"])
    assert m["recall_at_k"] == 0.5 and m["mrr"] == 0.5
    assert retrieval_metrics(chunks, [], []) == {"hit_at_k": None, "recall_at_k": None, "mrr": None}
    assert retrieval_metrics(chunks, ["GET /q"], ["nope.md"])["hit_at_k"] == 0.0


def test_testset_expected_sources_default_and_roundtrip(tmp_path):
    path = tmp_path / "t.json"
    save_testset([{"id": "q1", "question": "Why?", "expected_sources": ["webhooks.md"]}, {"id": "q2", "question": "x"}], path)
    got = load_testset(path)
    assert got[0].expected_sources == ["webhooks.md"] and got[1].expected_sources == []


def test_optional_generation_metrics_have_thresholds_and_old_runs_still_compare():
    assert status_for("semantic_similarity", 0.8) == "good" and status_for("semantic_similarity", 0.5) == "bad"
    assert status_for("factual_correctness", 0.6) == "warn" and status_for("factual_correctness", 0.4) == "bad"
    old = _run("a", {"hit_at_k": 0.8}, {"faithfulness": 0.9})  # saved before the metrics existed: keys absent
    new = _run("b", {"hit_at_k": 0.8}, {"faithfulness": 0.8, "semantic_similarity": 0.7, "factual_correctness": 0.5})
    by = {m["name"]: m for m in compare(old, new)["metrics"]}
    assert by["faithfulness"]["better"] == "a"
    for name in ("semantic_similarity", "factual_correctness"):  # measured on one side only: listed, not comparable
        assert by[name]["delta"] is None and by[name]["better"] == "tie"
    assert "semantic_similarity" not in {m["name"] for m in compare(old, old)["metrics"]}
