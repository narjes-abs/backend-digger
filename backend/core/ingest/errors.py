"""Errors raised while reading one file. The code is one of the ingest error codes."""


class IngestFileError(Exception):
    """A single file could not be loaded; `code` is a stable error code, e.g. `parse_failed`."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message
