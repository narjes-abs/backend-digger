"""Line format shared with mocks/logs/*.log.

    2026-10-15T10:42:00.000Z INFO  [ingest] run started name="Uploaded files" files=1 kind=upload

timestamp (UTC, ms) + level padded to 5 + [area] + message + key=value pairs.

Quoting rules for values (and keys are written as given):
- a value is written bare unless it is empty or contains whitespace, a double quote,
  a backslash or an equals sign;
- otherwise it is wrapped in double quotes, with backslash -> \\\\, quote -> \\" and
  newline / carriage return / tab -> \\n, \\r, \\t, so every record stays on one line.
- the message text itself only gets newline/CR/tab escaped (it is not quoted).
Level names: WARNING is written WARN, CRITICAL is written ERROR.
"""

import logging
import re
from datetime import UTC, datetime
from typing import Any

from core.logs.redact import redact
from core.logs.run_context import context_fields, phase_for

_LEVELS = {"WARNING": "WARN", "CRITICAL": "ERROR"}
_NEEDS_QUOTES = re.compile(r'[\s"\\=]|^$')


def _escape_ctrl(text: str) -> str:
    return text.replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t")


def format_value(value: Any) -> str:
    text = str(value)
    if _NEEDS_QUOTES.search(text):
        text = text.replace("\\", "\\\\").replace('"', '\\"')
        return f'"{_escape_ctrl(text)}"'
    return text


def log_event(logger: logging.Logger, level: int | str, message: str, **fields: Any) -> None:
    """Log message with key=value fields: log_event(log, "INFO", "run started", files=1)."""
    if isinstance(level, str):
        level = logging.getLevelName(level.upper())
    logger.log(level, message, extra={"fields": fields})


class AreaFormatter(logging.Formatter):
    """Formats records in the console log format and redacts secrets in the final line."""

    def __init__(self, area: str) -> None:
        super().__init__()
        self.area = area

    def format(self, record: logging.LogRecord) -> str:
        moment = datetime.fromtimestamp(record.created, tz=UTC)
        stamp = moment.strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"
        level = _LEVELS.get(record.levelname, record.levelname)[:5]
        line = f"{stamp} {level:<5} [{self.area}] {_escape_ctrl(record.getMessage())}"
        fields = dict(getattr(record, "fields", None) or {})
        for key, val in context_fields().items():  # the run this line belongs to; an explicit field wins
            fields.setdefault(key, val)
        if "run_id" in fields and "phase" not in fields:  # the pipeline step next to the run
            phase = phase_for(self.area, record.getMessage(), fields)
            if phase:
                fields["phase"] = phase
        pairs = " ".join(f"{key}={format_value(val)}" for key, val in fields.items())
        if pairs:
            line = f"{line} {pairs}"
        if record.exc_info:
            line = f"{line} exc={format_value(self.formatException(record.exc_info))}"
        return redact(line)
