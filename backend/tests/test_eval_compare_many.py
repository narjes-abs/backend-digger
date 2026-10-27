"""Multi-run compare (POST /eval/compare-many) and the test set id of a run."""

import json

import pytest
from test_eval_api import _wait, client  # noqa: F401  (fixture)

from core.eval.compare import compare_many, id_of_testset, load_for_compare, run_testset
from core.eval.run_store import EvalRunStore


def rows(n: int, prefix: str = "q") -> list[dict]:
    return [{"question_id": f"{prefix}{i}", "question": f"Question {i}?", "metrics": {}} for i in range(n)]


def run(rid: str, *, retrieval=None, ragas=None, tools=None, judge="google/gemini-2.5-flash", fmt="structured-v1",
        n=6, prefix="q", cost=0.06, status="done", testset=None, answer="openai/gpt-5-mini",
        mode=None) -> dict:
    summary: dict = {"cost_usd": cost}
    for g, v in (("retrieval", retrieval), ("ragas", ragas), ("tools", tools)):
        if v is not None:
            summary[g] = v
    cfg = {"chat_model": answer, "judge_model": judge, "answer_format": fmt}
    if mode:
        cfg["judge_mode"] = mode
    if testset:
        cfg["testset"] = testset
    return {"run_id": rid, "label": rid.upper(), "started_at": "2026-10-25T10:00:00Z", "status": status,
            "config": cfg, "summary": summary, "rows": rows(n, prefix), "answer_format": fmt}


R_GOOD = {"hit_at_k": 0.9, "recall_at_k": 0.9, "mrr": 0.8}
R_OK = {"hit_at_k": 0.95, "recall_at_k": 0.7, "mrr": 0.7}
R_BAD = {"hit_at_k": 1.0, "recall_at_k": 1.0, "mrr": 0.5}  # mrr below 0.6 = bad


def test_shared_metrics_overall_passes_and_winner():
    a = run("a", retrieval=R_GOOD, ragas={"faithfulness": 0.9, "answer_relevancy": 0.8,
                                          "context_precision": None, "context_recall": 0.8})
    b = run("b", retrieval=R_OK, ragas={"faithfulness": 0.7})
    c = run("c", retrieval=R_BAD)
    out = compare_many([a, b, c])
    assert out["shared_metrics"] == ["hit_at_k", "recall_at_k", "mrr"]  # only what every run has
    by = {r["run_id"]: r for r in out["runs"]}
    assert by["a"]["metrics"] == R_GOOD and by["a"]["overall"] == pytest.approx(0.8667, abs=1e-4)
    assert by["c"]["passes"] is False and by["c"]["bad_metrics"] == ["mrr"]
    assert by["a"]["passes"] and by["b"]["passes"]
    assert out["winner"] == "a"
    assert by["c"]["overall"] == pytest.approx(0.8333, abs=1e-4)
    assert out["best_by_metric"] == {"hit_at_k": "c", "recall_at_k": "c", "mrr": "a"}
    r = by["b"]
    assert r["answer_model"] == "openai/gpt-5-mini" and r["judge_model"] == "google/gemini-2.5-flash"
    assert r["questions"] == 6 and r["cost_per_question"] == pytest.approx(0.01) and r["label"] == "B"
    assert set(r) >= {"run_id", "label", "started_at", "answer_format", "testset", "metrics", "overall", "passes",
                      "bad_metrics", "cost_per_question"}
    assert out["warnings"] == []


def test_winner_is_a_passing_run_even_when_a_failing_one_scores_higher():
    hi_bad = run("x", retrieval={"hit_at_k": 1.0, "recall_at_k": 1.0, "mrr": 0.55})
    lo_ok = run("y", retrieval={"hit_at_k": 0.8, "recall_at_k": 0.8, "mrr": 0.7})
    out = compare_many([hi_bad, lo_ok])
    assert out["runs"][0]["overall"] > out["runs"][1]["overall"] and out["winner"] == "y"


def test_winner_is_null_when_no_run_passes():
    out = compare_many([run("a", retrieval=R_BAD), run("b", retrieval={"hit_at_k": 0.5, "recall_at_k": 0.5, "mrr": 0.5})])
    assert out["winner"] is None and not any(r["passes"] for r in out["runs"])


def test_tool_metrics_are_shared_but_avg_calls_is_left_out():
    tools = {"selection_accuracy": 0.9, "args_accuracy": 0.8, "no_tool_accuracy": 1.0, "avg_calls": 1.5}
    out = compare_many([run("a", retrieval=R_GOOD, tools=tools), run("b", retrieval=R_GOOD, tools=tools)])
    assert "selection_accuracy" in out["shared_metrics"] and "avg_calls" not in out["shared_metrics"]
    assert all(0 <= r["overall"] <= 1 for r in out["runs"])


def test_each_warning():
    a = run("a", retrieval=R_GOOD, judge="google/gemini-2.5-flash", fmt="structured-v1", n=6)
    b = run("b", retrieval=R_GOOD, judge="openai/gpt-5-mini", fmt="free-text", n=3, prefix="other")
    kinds = [w["kind"] for w in compare_many([a, b])["warnings"]]
    assert kinds == ["judge_differs", "testset_differs", "format_differs", "too_few_questions"]
    assert all(w["text"] for w in compare_many([a, b])["warnings"])
    c = run("c", retrieval=R_GOOD, judge=None)  # a run without a judge does not trigger judge_differs
    assert compare_many([a, c])["warnings"] == []


def test_testset_id_is_stable_and_recorded_value_wins():
    pairs = [("q1", "A?"), ("q2", "B?")]
    assert id_of_testset(pairs) == id_of_testset(reversed(pairs)) and id_of_testset(pairs).startswith("ts-")
    assert id_of_testset([("q1", "A?"), ("q2", "changed")]) != id_of_testset(pairs)
    assert id_of_testset([]) is None
    old = run("old", retrieval=R_GOOD)
    assert run_testset(old) == id_of_testset((r["question_id"], r["question"]) for r in old["rows"])
    assert run_testset(run("new", retrieval=R_GOOD, testset="ts-abc")) == "ts-abc"
    assert run_testset({"config": {}, "rows": []}) is None


def test_load_for_compare_errors():
    runs = {r["run_id"]: r for r in (run("a", retrieval=R_GOOD), run("b", retrieval=R_GOOD),
                                     run("r", retrieval=R_GOOD, status="running"))}
    get = runs.get
    for ids, msg in ((["a"], "2 to 20"), ([f"x{i}" for i in range(21)], "2 to 20"), (["a", "a"], "once"),
                     (["a", "nope"], r"unknown run id\(s\): nope"), (["a", "r"], "only finished runs")):
        with pytest.raises(ValueError, match=msg):
            load_for_compare(ids, get)
    assert [r["run_id"] for r in load_for_compare(["b", "a"], get)] == ["b", "a"]


def test_old_runs_without_newer_fields_load(tmp_path):
    """A run stored before answer_format / judge / testset existed still compares (judge null, testset from rows)."""
    store = EvalRunStore(tmp_path / "eval.sqlite", tmp_path / "runs")
    for rid in ("old1", "old2"):
        store.create({"run_id": rid, "label": rid, "started_at": "2026-10-20T10:00:00Z", "status": "running",
                      "config": {"answerer": "simple_rag", "modes": ["hybrid"], "k": 5}})
        store.finish({"run_id": rid, "status": "done", "finished_at": "2026-10-20T10:01:00Z", "done": 6, "total": 6,
                      "summary": {"retrieval": R_GOOD, "cost_usd": 0.0}, "rows": rows(6),
                      "config": {"answerer": "simple_rag", "modes": ["hybrid"], "k": 5}})
    out = compare_many(load_for_compare(["old1", "old2"], store.get))
    r = out["runs"][0]
    assert r["judge_model"] is None and r["answer_model"] is None and r["answer_format"] == "free-text"
    assert r["testset"] and r["testset"] == out["runs"][1]["testset"] and out["warnings"] == []
    listed = {x["run_id"]: x for x in store.list()}
    assert listed["old1"]["testset"] == r["testset"] and "rows" not in listed["old1"]
    assert store.get("old1")["testset"] == r["testset"]


# ---- API ------------------------------------------------------------------------------------------------------------

def test_compare_many_api_and_testset_on_runs(client):  # noqa: F811
    client.put("/eval/testset", json=[{"id": "q1", "question": "POST /v2/checkout", "expected_apis": ["POST /v2/checkout"]}])
    ids = []
    for label in ("one", "two"):
        r = client.post("/eval/runs", json={"label": label, "answerer": "none", "modes": ["keyword"], "k": 3,
                                            "groups": ["retrieval"]})
        ids.append(r.json()["run_id"])
        _wait(client, ids[-1])
    listing = client.get("/eval/runs").json()
    detail = client.get(f"/eval/runs/{ids[0]}").json()
    assert detail["testset"] and detail["testset"].startswith("ts-") and detail["config"]["testset"] == detail["testset"]
    assert {x["testset"] for x in listing} == {detail["testset"]}

    out = client.post("/eval/compare-many", json={"run_ids": ids})
    assert out.status_code == 200
    body = out.json()
    assert body["shared_metrics"] == ["hit_at_k", "recall_at_k", "mrr"] and body["winner"] in ids
    assert [w["kind"] for w in body["warnings"]] == ["too_few_questions", "too_few_questions"]
    assert set(body) == {"runs", "shared_metrics", "best_by_metric", "winner", "warnings"}

    for payload, msg in (({"run_ids": ids[:1]}, "2 to 20"), ({"run_ids": [ids[0], "nope"]}, "unknown"), ({}, "2 to 20")):
        r = client.post("/eval/compare-many", json=payload)
        assert r.status_code == 400 and msg in r.json()["detail"], r.text
    assert client.get("/eval/compare", params={"a": ids[0], "b": ids[1]}).status_code == 200  # the 2-run compare stays


def test_compare_many_rejects_an_unfinished_run(client):  # noqa: F811
    from core.config import get_settings

    store = EvalRunStore(get_settings().db_dir / "eval_fake.sqlite")
    store.create({"run_id": "busy", "label": "", "started_at": "2026-10-25T10:00:00Z", "status": "running",
                  "config": {"answerer": "none"}})
    store.create({"run_id": "busy2", "label": "", "started_at": "2026-10-25T10:00:00Z", "status": "running",
                  "config": {"answerer": "none"}})
    r = client.post("/eval/compare-many", json={"run_ids": ["busy", "busy2"]})
    assert r.status_code == 400 and "finished" in r.json()["detail"]
    assert json.dumps(r.json())


def test_no_shared_metrics_does_not_pass_and_missing_testsets_are_ignored():
    a = run("a", retrieval=R_GOOD)
    b = run("b", retrieval=R_GOOD)
    a["config"].pop("testset", None)
    out = compare_many([run("x", ragas={"faithfulness": 0.9}), run("y", retrieval=R_GOOD)])
    assert out["shared_metrics"] == [] and not any(r["passes"] for r in out["runs"]) and out["winner"] is None
    from core.eval.compare import _many_warnings
    runs = [{"judge_model": None, "testset": None, "answer_format": "f", "questions": 9},
            {"judge_model": None, "testset": "ts-1", "answer_format": "f", "questions": 9}]
    assert "testset_differs" not in [w["kind"] for w in _many_warnings(runs)]


def test_judge_mode_difference_warns_and_old_runs_count_as_ragas():
    a = run("a", retrieval=R_GOOD, mode="single")
    b = run("b", retrieval=R_GOOD)  # recorded before judge_mode existed
    out = compare_many([a, b])
    assert [r["judge_mode"] for r in out["runs"]] == ["single", "ragas"]
    assert "judge_mode_differs" in [w["kind"] for w in out["warnings"]]
    same = compare_many([a, run("c", retrieval=R_GOOD, mode="single")])
    assert "judge_mode_differs" not in [w["kind"] for w in same["warnings"]]


def test_runs_with_different_ragas_subsets_compare_on_shared_metrics():
    from core.eval.compare import compare

    a = run("a", ragas={"faithfulness": 0.9, "context_recall": 0.8})
    b = run("b", ragas={"context_recall": 0.6})  # faithfulness not chosen: key absent
    out = compare_many([a, b])
    assert out["shared_metrics"] == ["context_recall"]
    names = {m["name"]: m for m in compare(a, b)["metrics"]}
    assert names["faithfulness"]["b"] is None and names["faithfulness"]["delta"] is None
    assert names["context_recall"]["delta"] is not None


def test_own_metrics_keep_every_value_while_metrics_stay_shared():
    full = run("a", retrieval=R_GOOD, ragas={"faithfulness": 0.9}, tools={"selection_accuracy": 0.9, "avg_calls": 2.0})
    two = run("b", retrieval={"hit_at_k": 1.0, "mrr": 0.9})
    one = run("c", retrieval={"hit_at_k": 1.0})
    out = compare_many([full, two, one])
    by = {r["run_id"]: r for r in out["runs"]}
    assert out["shared_metrics"] == ["hit_at_k"]
    assert all(set(r["metrics"]) == {"hit_at_k"} for r in out["runs"])  # unchanged: shared only
    assert by["a"]["own_metrics"] == {**R_GOOD, "faithfulness": 0.9, "selection_accuracy": 0.9, "avg_calls": 2.0}
    assert by["b"]["own_metrics"] == {"hit_at_k": 1.0, "mrr": 0.9}
    assert by["c"]["own_metrics"] == {"hit_at_k": 1.0}
    assert by["a"]["overall"] == pytest.approx(0.9)  # overall stays over the shared metrics: hit_at_k only
