"""Errors raised while reading one file. The code is one of the ingest error codes."""

import re

_ABS_PATH = re.compile(r"(?<![\w/.])(?:[A-Za-z]:\\|/)(?:[^\s'\"/\\]+[/\\])*([^\s'\"/\\]+)")


def path_safe(message: str) -> str:
    """The message with every absolute file path cut down to its file name (library errors name the full path)."""
    return _ABS_PATH.sub(r"\1", message)


class IngestFileError(Exception):
    """A single file could not be loaded; `code` is a stable error code, e.g. `parse_failed`."""

    def __init__(self, code: str, message: str):
        message = path_safe(message)
        super().__init__(message)
        self.code = code
        self.message = message
