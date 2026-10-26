"""Logging package: get_logger(area) writes console-compatible lines to data/logs/<area>.log."""

from core.logs.area_logger import AREAS, get_logger, reset_loggers
from core.logs.log_format import log_event

__all__ = ["AREAS", "get_logger", "log_event", "reset_loggers"]
