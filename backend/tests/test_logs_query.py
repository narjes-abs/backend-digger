import json
from datetime import datetime
from pathlib import Path

import pytest

from core.logs.query import QueryError, compile_query, make_predicate, parse_query

CASES = json.loads((Path(__file__).parents[2] / "frontend/src/features/dev-console/modules/logs/query-cases.json").read_text(encoding="utf-8"))
NOW = datetime.fromisoformat(CASES["now"])
ENTRIES = CASES["entries"]


@pytest.mark.parametrize("case", CASES["parse"], ids=lambda c: c["q"] or "<empty>")
def test_parse_matches_shared_cases(case):
    assert parse_query(case["q"]) == case["ast"]


@pytest.mark.parametrize("case", CASES["errors"], ids=lambda c: c["q"])
def test_errors_report_a_position(case):
    with pytest.raises(QueryError) as err:
        parse_query(case["q"])
    assert err.value.pos == case["pos"]
    assert case["message"] in err.value.message
    assert f"position {case['pos'] + 1}" in str(err.value)
    assert err.value.end > err.value.pos or err.value.pos == len(case["q"])


@pytest.mark.parametrize("case", CASES["match"], ids=lambda c: c["q"] or "<empty>")
def test_match_matches_shared_cases(case):
    pred = make_predicate(case["q"], NOW) or (lambda _e: True)
    assert [e["line"] for e in ENTRIES if pred(e)] == case["lines"]


def test_precedence_and_binds_tighter_than_or():
    pred = compile_query(parse_query("level:warn OR level:error ms>1000"), NOW)
    assert [e["line"] for e in ENTRIES if pred(e)] == [3, 4]  # warn, or (error and slow)


def test_empty_query_has_no_predicate():
    assert make_predicate("  ", NOW) is None and make_predicate(None) is None


def test_garbage_never_raises_anything_but_query_error():
    for q in ['"', "(((", ")))", "\\", "-", "a OR OR b", "level:", "ms>>5", "time:", "NOT NOT", "x:\"", "(-)"]:
        try:
            parse_query(q)
        except QueryError:
            pass


def test_answer_check_line_fields_are_searchable(tmp_path):
    """The agent's `answer_check status=.. attempts=.. reasons=.. ms=..` line: its pairs are fields, so
    `status=retried` style searches and the field list work without special parsing."""
    from core.logs import reader

    lines = ["2026-10-25T09:00:00.000Z INFO  [agent] answer_check status=retried attempts=2 reasons=unknown_api,file_name ms=840",
             "2026-10-25T09:01:00.000Z INFO  [agent] answer_check status=pass attempts=1 reasons=- ms=3"]
    (tmp_path / "agent.log").write_text("\n".join(lines) + "\n", encoding="utf-8")
    entries = [reader.parse_line(ln) for ln in lines]
    assert entries[0]["text"] == "answer_check"
    assert entries[0]["fields"] == {"status": "retried", "attempts": "2", "reasons": "unknown_api,file_name", "ms": "840"}
    for q, want in (("status=retried", [True, False]), ("answer_check attempts>1", [True, False]),
                    ("reasons:*unknown_api*", [True, False]), ("status!=retried ms<10", [False, True])):
        pred = make_predicate(q, NOW)
        assert [pred(e) for e in entries] == want, q
    names = {f["name"] for f in reader.area_fields("agent", "all", logs_dir=tmp_path)["fields"]}
    assert {"status", "attempts", "reasons", "ms"} <= names
