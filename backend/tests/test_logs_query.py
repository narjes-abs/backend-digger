import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from core.logs.query import (
    Ago,
    Day,
    QueryError,
    Span,
    compile_query,
    make_predicate,
    parse_query,
    parse_time_spec,
)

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


def _utc(*args):
    return datetime(*args, tzinfo=UTC)


@pytest.mark.parametrize("value, spec", [
    ("now", Ago(timedelta(0))),
    ("-90m", Ago(timedelta(minutes=90))),
    ("-1w", Ago(timedelta(weeks=1))),
    ("today", Day(0)),
    ("yesterday", Day(1)),
    ("2026-10-25", Span(_utc(2026, 10, 25), _utc(2026, 10, 26))),
    ("2026-10-25T11:10", Span(_utc(2026, 10, 25, 11, 10), _utc(2026, 10, 25, 11, 11))),
    ("2026-10-25T11:10:05", Span(_utc(2026, 10, 25, 11, 10, 5), _utc(2026, 10, 25, 11, 10, 6))),
    ("2026-10-25T11:10:05.250Z", Span(_utc(2026, 10, 25, 11, 10, 5, 250000), _utc(2026, 10, 25, 11, 10, 5, 251000))),
    ("2026-10-25T13:10+02:00", Span(_utc(2026, 10, 25, 11, 10), _utc(2026, 10, 25, 11, 11))),  # offsets are converted to UTC
    ("1h", None), ("-1x", None), ("tomorrow", None), ("2026-13-01", None), ("2026-02-30", None), ("2026-10-25Z", None), ("", None),
])
def test_time_spec_table(value, spec):
    assert parse_time_spec(value) == spec


@pytest.mark.parametrize("q, lines", [
    ("time>=-30m", [6, 7]),  # 12:00 and 12:20; now is 12:30
    ("time<-1h", [1, 2, 3]),
    ("time:2026-10-25T11:10", [2]),
    ("time!=2026-10-25T11:10", [1, 3, 4, 5, 6, 7]),
    ("time>2026-10-25T11:10 time<2026-10-25T11:45", [3, 4]),
    ("time:today", [1, 2, 3, 4, 5, 6, 7]),
    ("time:yesterday", []),
    ("-time:today", []),
])
def test_time_predicates(q, lines):
    pred = make_predicate(q, NOW)
    assert [e["line"] for e in ENTRIES if pred(e)] == lines


def test_entries_without_a_parsed_moment_use_their_time_text():
    pred = make_predicate("time>=-1h", NOW)
    assert pred({"time": "2026-10-25T12:00:00.000Z"}) and not pred({"time": "2026-10-25T10:00:00.000Z"})


@pytest.mark.parametrize("bad", ["", "garbage", "2026-13-40", None])
def test_unreadable_entry_time_matches_no_time_comparison(bad):
    entry = {"time": bad}
    for q in ("time>=-1h", "time<-1h", "time!=-1h", "time:2026-10-25", "time!=2026-10-25", "time:today"):
        assert make_predicate(q, NOW)(entry) is False, q


@pytest.mark.parametrize("q, matches, misses", [
    ("level>=warn", ["WARN", "ERROR"], ["INFO", "DEBUG"]),
    ("level:WARNING", ["WARN"], ["ERROR"]),
    ("level:critical", ["ERROR"], ["WARN"]),
    ("level!=info", ["WARN", "DEBUG"], ["INFO"]),
    ("level:w*", ["WARN"], ["INFO"]),
])
def test_level_table(q, matches, misses):
    pred = make_predicate(q, NOW)
    entry = lambda level: {"level": level, "area": "agent", "message": "", "fields": {}}
    assert all(pred(entry(lv)) for lv in matches) and not any(pred(entry(lv)) for lv in misses)


@pytest.mark.parametrize("q, fields, want", [
    ("ms>5", {"ms": "10"}, True),
    ("ms>5", {"ms": "abc"}, False),  # a non-number never compares
    ("ms>5", {}, False),
    ("ms=10", {"ms": "10.0"}, True),  # numbers compare as numbers
    ("ms!=10", {}, True),  # a missing field is "not equal"
    ("tool:Find*", {"tool": "find_api"}, True),
    ("tool:find\\*", {"tool": "find_api"}, False),  # an escaped star is a literal star
    ("tool:find\\*", {"tool": "find*"}, True),
    ('name:"a b"', {"name": "A B"}, True),
])
def test_field_table(q, fields, want):
    entry = {"level": "INFO", "area": "agent", "message": "", "fields": fields, "line": 1}
    assert make_predicate(q, NOW)(entry) is want


@pytest.mark.parametrize("q, message, want", [
    ("TIMEOUT", "a timeout happened", True),
    ("time*out", "a timeout happened", True),
    ('"a time"', "a timeout happened", True),
    ("OR", None, None),
    ("a or b", "just b", False),  # lower case or is an ordinary word
    ("a OR b", "just b", True),
    ("NOT a b", "b only", True),
    ("-a", "has a", False),
])
def test_text_and_operator_table(q, message, want):
    if message is None:
        with pytest.raises(QueryError):
            parse_query(q)
        return
    assert make_predicate(q, NOW)({"level": "INFO", "area": "x", "message": message, "fields": {}}) is want


def test_compile_defaults_now_to_the_current_time():
    pred = compile_query(parse_query("time>=-1m"))
    assert pred({"time": datetime.now(UTC).isoformat()}) and not pred({"time": "2020-01-01T00:00:00Z"})


def test_many_wildcards_finish_fast_and_still_match():
    import time

    text = "a" * 300 + "b"
    pred = make_predicate("*a*a*a*a*a*a*a*a*a*a*a*a*c")
    t0 = time.perf_counter()
    assert not pred({"message": text, "level": "INFO", "area": "x", "fields": {}})
    assert time.perf_counter() - t0 < 0.5
    assert make_predicate("a**b")({"message": text, "level": "INFO", "area": "x", "fields": {}})
    assert make_predicate("area:a*b*c")({"message": "", "level": "INFO", "area": "aXbYc", "fields": {}})
    assert not make_predicate("area:a*b")({"message": "", "level": "INFO", "area": "aXbY", "fields": {}})


def test_time_spec_overflow_is_not_a_time():
    assert parse_time_spec("-9999999w") is None
    assert parse_time_spec("9999-12-31") is None
    with pytest.raises(QueryError):
        make_predicate("time>-9999999w")
