import pytest

from core.retrieval.fusion import reciprocal_rank_fusion as rrf


def test_rrf_maths():
    out = rrf({"a": ["x", "y"], "b": ["y", "z"]}, k=60)
    scores = {i: s for i, s, _ in out}
    assert scores["x"] == pytest.approx(1 / 61)
    assert scores["y"] == pytest.approx(1 / 62 + 1 / 61)
    assert scores["z"] == pytest.approx(1 / 62)
    assert [i for i, _, _ in out] == ["y", "x", "z"]


def test_contributions_are_ranks_per_list():
    out = {i: r for i, _, r in rrf({"a": ["x", "y"], "b": ["y"]})}
    assert out["x"] == {"a": 1}
    assert out["y"] == {"a": 2, "b": 1}


def test_weights_shift_the_order():
    lists = {"sem": ["s1", "s2"], "kw": ["k1", "k2"]}
    assert rrf(lists, {"sem": 0.9, "kw": 0.1})[0][0] == "s1"
    assert rrf(lists, {"sem": 0.1, "kw": 0.9})[0][0] == "k1"
    assert rrf(lists, {"sem": 1.0, "kw": 0.0})[-1][1] == 0.0


def test_ties_keep_first_seen_order():
    out = rrf({"a": ["x"], "b": ["y"]})
    assert [i for i, _, _ in out] == ["x", "y"]


def test_empty_lists():
    assert rrf({}) == []
    assert rrf({"a": [], "b": []}) == []
    assert [i for i, _, _ in rrf({"a": [], "b": ["z"]})] == ["z"]


def test_duplicate_in_one_list_counts_once():
    out = rrf({"a": ["x", "x"]})
    assert out == [("x", pytest.approx(1 / 61), {"a": 1})]
