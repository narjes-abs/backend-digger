import logging
import re
import threading
from logging.handlers import RotatingFileHandler

import pytest

from core.logs import AREAS, get_logger, log_event, reset_loggers
from core.logs.log_format import AreaFormatter, format_value
from core.logs.redact import redact

LINE_RE = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z (DEBUG|INFO |WARN |ERROR) \[[a-z]+\] .+$"
)
FAKE_KEY = "sk-or-v1-TESTKEYTESTKEY"


@pytest.fixture
def logs_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("LOGS_DIR", str(tmp_path))
    monkeypatch.delenv("LOG_LEVEL", raising=False)
    monkeypatch.delenv("LOG_ECHO", raising=False)
    reset_loggers()
    yield tmp_path
    reset_loggers()


def _own(logger):
    return [h for h in logger.handlers if getattr(h, "_backend_digger_handler", False)]


def read(logs_dir, area="ingest"):
    return (logs_dir / f"{area}.log").read_text(encoding="utf-8").splitlines()


def test_line_matches_mock_format(logs_dir):
    log = get_logger("ingest")
    log_event(log, "INFO", "run started", name="Uploaded files", files=1, kind="upload")
    log.warning("careful")
    log.error("boom", extra={"fields": {"code": "unsupported_type"}})
    lines = read(logs_dir)
    assert all(LINE_RE.match(line) for line in lines)
    assert lines[0].endswith('INFO  [ingest] run started name="Uploaded files" files=1 kind=upload')
    assert " WARN  [ingest] careful" in lines[1]
    assert lines[2].endswith("ERROR [ingest] boom code=unsupported_type")


def test_quoting_rules():
    assert format_value("plain") == "plain"
    assert format_value(3) == "3"
    assert format_value("a b") == '"a b"'
    assert format_value("") == '""'
    assert format_value('say "hi"') == '"say \\"hi\\""'
    assert format_value("a=b") == '"a=b"'
    assert format_value("back\\slash") == '"back\\\\slash"'
    assert format_value("l1\nl2") == '"l1\\nl2"'


def test_message_stays_on_one_line(logs_dir):
    get_logger("api").info("two\nlines")
    assert read(logs_dir, "api") == [read(logs_dir, "api")[0]]
    assert "two\\nlines" in read(logs_dir, "api")[0]


def test_formatter_area_in_brackets():
    rec = logging.LogRecord("x", logging.DEBUG, "f", 1, "hi", None, None)
    assert " DEBUG [guards] hi" in AreaFormatter("guards").format(rec)


def test_rotation_settings(logs_dir):
    handler = _own(get_logger("agent"))[0]
    assert isinstance(handler, RotatingFileHandler)
    assert handler.maxBytes == 5 * 1024 * 1024
    assert handler.backupCount == 3
    assert handler.encoding == "utf-8"


def test_no_duplicate_handlers_and_no_propagation(logs_dir):
    a = get_logger("ingest")
    b = get_logger("ingest")
    assert a is b and len(_own(a)) == 1 and a.propagate is False
    a.info("once")
    assert len(read(logs_dir)) == 1


def test_unknown_area_raises(logs_dir):
    with pytest.raises(ValueError):
        get_logger("nope")
    assert set(AREAS) == {"ingest", "retrieval", "agent", "api", "guards", "eval"}


def test_log_level_env(logs_dir, monkeypatch):
    monkeypatch.setenv("LOG_LEVEL", "WARNING")
    reset_loggers()
    log = get_logger("retrieval")
    log.info("hidden")
    log.warning("shown")
    assert len(read(logs_dir, "retrieval")) == 1


def test_echo_adds_stderr_handler(logs_dir, monkeypatch):
    monkeypatch.setenv("LOG_ECHO", "1")
    reset_loggers()
    assert len(_own(get_logger("ingest"))) == 2


def test_threads_no_loss_no_interleaving(logs_dir):
    log = get_logger("ingest")

    def work(n):
        for i in range(200):
            log_event(log, "INFO", "tick", thread=n, i=i, pad="x" * 50)

    threads = [threading.Thread(target=work, args=(n,)) for n in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    lines = read(logs_dir)
    assert len(lines) == 1600
    assert all(LINE_RE.match(line) and line.endswith("x" * 50) for line in lines)
    assert len({line.split("thread=")[1] for line in lines}) == 1600


@pytest.mark.parametrize(
    "raw",
    [
        "key sk-abcdefghijkl1234 end",
        "key sk-or-v1-abcdef123456 end",
        "Authorization: Bearer abc.def-123_xyz",
        "Authorization: Basic dXNlcjpwYXNz",
        "header Bearer abc123def456",
        "api_key=hunter2hunter2",
        "API-KEY: hunter2hunter2",
    ],
)
def test_redact_patterns(raw):
    out = redact(raw)
    for secret in ("abcdefghijkl1234", "abcdef123456", "abc.def-123_xyz", "dXNlcjpwYXNz",
                   "abc123def456", "hunter2hunter2"):
        assert secret not in out


def test_redact_live_key_from_env(logs_dir, monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", FAKE_KEY)
    assert FAKE_KEY not in redact(f"using {FAKE_KEY} now")
    get_logger("api").info(f"calling with {FAKE_KEY}", extra={"fields": {"k": FAKE_KEY}})
    text = (logs_dir / "api.log").read_text()
    assert "TESTKEYTESTKEY" not in text and "***" in text


def test_redact_leaves_normal_text():
    assert redact("file=notes.docx stage=loading ok") == "file=notes.docx stage=loading ok"
