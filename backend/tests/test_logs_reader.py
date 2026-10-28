from datetime import UTC, datetime

import pytest

from core.logs.reader import (
    area_overview,
    area_stats,
    line_at_time,
    parse_line,
    raw_lines,
    read_entries,
)

NOW = datetime(2026, 10, 25, 12, 30, tzinfo=UTC)
OLD = [
    "2026-10-24T09:00:00.000Z INFO  [agent] turn session=a ms=10",
    "2026-10-20T09:00:00.000Z ERROR [agent] turn failed session=b error=\"Old: x\"",
]
CUR = [
    "2026-10-25T11:05:00.000Z INFO  [agent] turn session=c ms=20",
    "2026-10-25T11:10:00.000Z ERROR [agent] turn failed session=d error=\"GraphRecursionError: limit 16\"",
    "Traceback (most recent call last):",
    "2026-10-25T11:20:00.000Z WARN  [agent] slow ms=999",
    "2026-10-25T11:30:00.000Z ERROR [agent] turn failed session=e error=\"GraphRecursionError: limit 16\"",
    "2026-10-25T12:",  # partial write
]


@pytest.fixture
def logs(tmp_path):
    (tmp_path / "agent.log.1").write_text("\n".join(OLD) + "\n", encoding="utf-8")
    (tmp_path / "agent.log").write_text("\n".join(CUR), encoding="utf-8")
    return tmp_path


def test_parse_line_fields_and_text():
    e = parse_line('2026-10-25T11:10:00.000Z ERROR [agent] turn failed session=d error="RuntimeError: a b"')
    assert e["level"] == "ERROR" and e["area"] == "agent" and e["text"] == "turn failed"
    assert e["fields"] == {"session": "d", "error": "RuntimeError: a b"}


@pytest.mark.parametrize("bad", ["", "Traceback (most recent call last):", "2026-10-25T12:", "2026-13-45T99:99:99Z INFO [x] y", "\x00\xff garbage"])
def test_parse_line_odd_lines_are_none(bad):
    assert parse_line(bad) is None


def test_parse_line_warning_alias():
    assert parse_line("2026-10-25T11:20:00Z WARNING [api] hi")["level"] == "WARN"


def test_entries_span_rotated_files_with_continuous_line_numbers(logs):
    res = read_entries("agent", logs_dir=logs, order="asc", limit=100)
    assert [e["line"] for e in res["entries"]] == [1, 2, 3, 4, 6, 7]  # line 5 is the traceback, line 8 is partial
    assert res["total"] == 6


def test_entries_filters_and_paging(logs):
    assert read_entries("agent", level="error", logs_dir=logs)["total"] == 3
    assert read_entries("agent", text="GRAPHRECURSION", logs_dir=logs)["total"] == 2
    assert read_entries("agent", since="2026-10-25T00:00:00Z", until="2026-10-25T11:15:00Z", logs_dir=logs)["total"] == 2
    page = read_entries("agent", limit=2, offset=1, logs_dir=logs)
    assert [e["line"] for e in page["entries"]] == [6, 4] and page["total"] == 6


def test_unknown_area_and_missing_files(tmp_path):
    with pytest.raises(ValueError):
        read_entries("nope", logs_dir=tmp_path)
    assert read_entries("api", logs_dir=tmp_path)["entries"] == []
    assert area_stats("api", "24h", NOW, logs_dir=tmp_path)["total"] == 0


def test_stats_24h(logs):
    s = area_stats("agent", "24h", NOW, logs_dir=logs)
    assert s["counts"] == {"DEBUG": 0, "INFO": 1, "WARN": 1, "ERROR": 2} and s["total"] == 4
    assert s["error_share"] == 50.0 and s["lines"] == 8
    assert len(s["buckets"]) == 24 and s["buckets"][-2]["label"] == "11:00" and s["buckets"][-2]["error_share"] == 50.0
    assert s["busiest"]["label"] == "11:00" and s["busiest"]["events"] == 4
    assert s["top_messages"][0]["text"] == "turn failed" and s["top_messages"][0]["count"] == 2
    assert s["verdict"] == "agent: 2 errors in 24 h, both GraphRecursionError"
    assert s["first_time"].startswith("2026-10-20") and s["last_time"].startswith("2026-10-25T11:30")


def test_stats_longer_range_uses_days(logs):
    s = area_stats("agent", "7d", NOW, logs_dir=logs)
    assert s["unit"] == "day" and len(s["buckets"]) == 7 and s["total"] == 6
    assert area_stats("agent", "30d", NOW, logs_dir=logs)["total"] == 6
    with pytest.raises(ValueError):
        area_stats("agent", "1y", NOW, logs_dir=logs)


def test_verdict_variants(tmp_path):
    (tmp_path / "api.log").write_text("2026-10-25T11:00:00Z INFO  [api] ok\n2026-10-25T11:01:00Z WARN  [api] slow\n", encoding="utf-8")
    assert area_stats("api", "24h", NOW, logs_dir=tmp_path)["verdict"] == "api: no errors in 24 h, 1 warning"
    assert area_stats("api", "24h", datetime(2027, 1, 1, tzinfo=UTC), logs_dir=tmp_path)["verdict"] == "api: no events in 24 h"


def test_overview_row(logs):
    o = area_overview("agent", NOW, logs_dir=logs)
    assert o["lines"] == 8 and o["errors_24h"] == 2 and o["last_entry"]["line"] == 7


def test_raw_lines_window_keeps_odd_lines(logs):
    r = raw_lines("agent", 4, 6, logs_dir=logs)
    assert r["total"] == 8 and [x["n"] for x in r["lines"]] == [4, 5, 6]
    assert r["lines"][1] == {"n": 5, "text": "Traceback (most recent call last):", "level": None,
                           "run_id": "", "run_name": "", "source": "", "phase": ""}
    assert raw_lines("agent", 50, 60, logs_dir=logs)["lines"] == []


def test_line_at_time(logs):
    assert line_at_time("agent", "2026-10-25T11:06:00Z", logs_dir=logs) == 4
    assert line_at_time("agent", "2026-10-25T11:15:00Z", last=True, logs_dir=logs) == 4
    assert line_at_time("agent", "2030-01-01T00:00:00Z", logs_dir=logs) is None


def test_non_utf8_bytes_do_not_crash(tmp_path):
    (tmp_path / "api.log").write_bytes(b"2026-10-25T11:00:00Z INFO  [api] caf\xe9\n\xff\xfe\n")
    assert read_entries("api", logs_dir=tmp_path)["total"] == 1


def test_feed_log_lines_follow_the_readers_numbering_after_a_rotation(tmp_path, monkeypatch):
    from types import SimpleNamespace

    from core.ingest.feeds import log_lines
    from core.logs.reader import find_entries, raw_lines

    old = ["2026-10-24T09:00:00.000Z INFO  [ingest] file done run_id=r0 file=old.md chunks=1", "stray line"]
    cur = [
        '2026-10-25T09:00:00.000Z INFO  [ingest] file done run_id=r1 file=a.md chunks=2',
        '2026-10-25T09:00:01.000Z ERROR [ingest] file failed run_id=r1 file="b c.md" stage=parse',
    ]
    (tmp_path / "ingest.log.1").write_text("\n".join(old) + "\n", encoding="utf-8")
    (tmp_path / "ingest.log").write_text("\n".join(cur) + "\n", encoding="utf-8")
    settings = SimpleNamespace(logs_dir=tmp_path)
    monkeypatch.setattr("core.ingest.feeds.get_settings", lambda: settings)
    monkeypatch.setattr("core.logs.reader.get_settings", lambda: settings)

    found = log_lines()
    assert found[("r1", "a.md")] == 3 and found[("r1", "b c.md")] == 4  # the rotated file counts first
    assert found[("r0", "old.md")] == 1
    for (run_id, name), n in found.items():
        assert f"run_id={run_id}" in raw_lines("ingest")["lines"][n - 1]["text"]
    assert [e["line"] for e in find_entries("ingest", ("file done",))] == [1, 3]


def test_parsed_entries_are_cached_per_file_until_it_changes(tmp_path, monkeypatch):
    from core.logs import reader

    (tmp_path / "agent.log").write_text("\n".join(CUR[:2]) + "\n", encoding="utf-8")
    calls = []
    real = reader.parse_line
    monkeypatch.setattr(reader, "parse_line", lambda line: calls.append(line) or real(line))
    first = read_entries("agent", logs_dir=tmp_path)
    n = len(calls)
    assert n and read_entries("agent", logs_dir=tmp_path) == first and len(calls) == n  # nothing re-parsed
    with (tmp_path / "agent.log").open("a", encoding="utf-8") as f:
        f.write(CUR[4] + "\n")
    after = read_entries("agent", logs_dir=tmp_path)
    assert after["total"] == first["total"] + 1 and [e["line"] for e in after["entries"]] == [3, 2, 1]


def test_cached_line_numbers_follow_a_rotation(tmp_path):
    (tmp_path / "agent.log").write_text("\n".join(CUR[:2]) + "\n", encoding="utf-8")
    assert [e["line"] for e in read_entries("agent", logs_dir=tmp_path, order="asc")["entries"]] == [1, 2]
    (tmp_path / "agent.log").rename(tmp_path / "agent.log.1")
    (tmp_path / "agent.log").write_text(CUR[4] + "\n", encoding="utf-8")
    rows = read_entries("agent", logs_dir=tmp_path, order="asc")["entries"]
    assert [e["line"] for e in rows] == [1, 2, 3] and rows[2]["message"].startswith("turn failed")
