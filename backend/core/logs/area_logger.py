"""Per-area loggers writing data/logs/<area>.log (rotating, thread-safe, redacted)."""

import logging
import os
import sys
from logging.handlers import RotatingFileHandler

from core.config import get_settings
from core.logs.log_format import AreaFormatter

AREAS = ("ingest", "retrieval", "agent", "api", "guards", "eval")
MAX_BYTES = 5 * 1024 * 1024
BACKUP_COUNT = 3
_PREFIX = "backend_digger."
_MARK = "_backend_digger_handler"


def _level() -> int:
    name = os.getenv("LOG_LEVEL", "INFO").strip().upper()
    level = logging.getLevelName(name)
    return level if isinstance(level, int) else logging.INFO


def get_logger(area: str) -> logging.Logger:
    """Return the logger for an area; handlers are attached once."""
    if area not in AREAS:
        raise ValueError(f"unknown log area {area!r}; expected one of {', '.join(AREAS)}")
    logger = logging.getLogger(_PREFIX + area)
    with logging._lock:  # type: ignore[attr-defined]  # one handler set even under races
        if any(getattr(h, _MARK, False) for h in logger.handlers):
            return logger
        logs_dir = get_settings().logs_dir
        logs_dir.mkdir(parents=True, exist_ok=True)
        formatter = AreaFormatter(area)
        file_handler = RotatingFileHandler(
            logs_dir / f"{area}.log", maxBytes=MAX_BYTES, backupCount=BACKUP_COUNT, encoding="utf-8"
        )
        file_handler.setFormatter(formatter)
        setattr(file_handler, _MARK, True)
        logger.addHandler(file_handler)
        if os.getenv("LOG_ECHO") == "1":
            echo = logging.StreamHandler(sys.stderr)
            echo.setFormatter(formatter)
            setattr(echo, _MARK, True)
            logger.addHandler(echo)
        logger.setLevel(_level())
        logger.propagate = False
    return logger


def reset_loggers() -> None:
    """Close and remove all area handlers (for tests)."""
    for area in AREAS:
        logger = logging.getLogger(_PREFIX + area)
        for handler in [h for h in logger.handlers if getattr(h, _MARK, False)]:
            logger.removeHandler(handler)
            handler.close()
