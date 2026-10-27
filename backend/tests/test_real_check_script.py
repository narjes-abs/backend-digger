"""scripts/real_model_check.py: the pure helpers, the tee scorer and --dry-run (no network, no models)."""

import asyncio
import importlib.util
from pathlib import Path

import pytest

from core.eval.ragas_metrics import RagasInput

_PATH = Path(__file__).resolve().parents[2] / "scripts" / "real_model_check.py"
_spec = importlib.util.spec_from_file_location("real_model_check", _PATH)
rmc = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(rmc)

INP = RagasInput("q?", "a", ["c"], "r")


def test_tee_returns_single_and_records_ragas():
    async def single(name, inp):
        return 0.7, "note"

    async def ragas(name, inp):
        return 0.4

    side = {}
    got = asyncio.run(rmc.make_tee(single, ragas, side)("faithfulness", INP))
    assert got == (0.7, "note") and side[("q?", "faithfulness")] == 0.4


def test_tee_survives_failing_ragas():
    async def single(name, inp):
        return 0.5

    async def ragas(name, inp):
        raise RuntimeError("boom")

    side = {}
    assert asyncio.run(rmc.make_tee(single, ragas, side)("context_recall", INP)) == 0.5
    assert isinstance(side[("q?", "context_recall")], RuntimeError)


def test_stats_helpers():
    pairs = [(0.2, 0.3), (0.5, 0.5), (0.9, 0.6)]
    assert rmc.mean_abs_diff(pairs) == pytest.approx(0.1333, abs=1e-4)
    assert rmc.share_within(pairs) == pytest.approx(0.6667, abs=1e-4)
    assert rmc.spearman([(1, 1), (2, 2), (3, 3)]) == 1.0
    assert rmc.spearman([(1, 3), (2, 2), (3, 1)]) == -1.0
    assert rmc.spearman([(1, 5), (2, 5)]) is None and rmc.spearman([]) is None
    assert rmc.mean_abs_diff([]) is None


def test_compare_and_provider_checks():
    rows = [{"question_id": "q1", "question": "q?", "metrics": {"faithfulness": 1.0}, "judge_notes": {}, "answer": "x",
             "tools": {"called": [{}, {}]}, "error": None},
            {"question_id": "q2", "question": "p?", "metrics": {}, "answer": "", "error": "E"}]
    side = {("q?", "faithfulness"): (0.5, "unsupported: z")}
    c = rmc.compare_judges(rows, side)
    assert c["biggest_disagreements"][0]["diff"] == 0.5 and c["stats"]["faithfulness"]["n"] == 1
    assert rmc.provider_checks(rows) == {"rows": 2, "rows_with_error": 1, "rows_with_2plus_tool_calls": 1,
                                         "rows_with_empty_answer": 1}


def _data(monkeypatch, tmp_path, key):
    db = tmp_path / "db"
    (db / "chroma").mkdir(parents=True)
    (db / "keywords.sqlite").write_text("")
    monkeypatch.setenv("DB_DIR", str(db))
    if key:
        monkeypatch.setenv("OPENROUTER_API_KEY", "dummy-key-value")
    else:
        monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)


def test_dry_run_needs_key(monkeypatch, tmp_path, capsys):
    _data(monkeypatch, tmp_path, key=False)
    assert rmc.main(["--dry-run", "--out", str(tmp_path / "o")]) == 1
    assert "OPENROUTER_API_KEY is not set" in capsys.readouterr().out


def test_dry_run_ok_with_key_and_data(monkeypatch, tmp_path, capsys):
    from core.eval.testset import TestItem

    _data(monkeypatch, tmp_path, key=True)
    monkeypatch.setattr("core.eval.testset.load_testset", lambda *a, **k: [TestItem(id="q1", question="x?")] * 3)
    assert rmc.main(["--dry-run", "--n", "2", "--out", str(tmp_path / "o")]) == 0
    out = capsys.readouterr().out
    assert "questions: 2" in out and "dummy-key-value" not in out and not (tmp_path / "o").exists()
