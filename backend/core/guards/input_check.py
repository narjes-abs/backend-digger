"""Checks on a user question before it reaches the agent.

`validate_question(text, settings=None)` returns the stripped text or raises `GuardError(code, message)`.
Codes: `empty`, `too_long` (setting MAX_QUESTION_CHARS, default 2000), `injection` (rules from `injection_scan`),
`unsupported_content` (control characters). The message is friendly and generic; the rule goes only to
`guards.log`, together with at most 80 characters of the text (never the full text). Every check writes one line: `question blocked ...` (WARN) or `question passed ...` (INFO).
"""

import time
import unicodedata

from core.config import Settings, get_settings
from core.guards.injection_scan import scan_text
from core.logs import get_logger, log_event

_LOG_TEXT_MAX = 80
_ALLOWED_CONTROL = "\n\r\t"

MESSAGES = {
    "empty": "Please type a question.",
    "too_long": "That question is too long. Please shorten it and try again.",
    "injection": "I can't process that message. Please rephrase your question about the APIs.",
    "unsupported_content": "The message contains characters I can't read. Please remove them and try again.",
}


class GuardError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _block(code: str, text: str, rule: str = "") -> GuardError:
    snippet = text[:_LOG_TEXT_MAX].replace("\n", " ").encode("unicode_escape").decode("ascii")
    get_logger("guards").warning("question blocked code=%s rule=%s length=%d text=%r", code, rule or "-", len(text), snippet)
    return GuardError(code, MESSAGES[code])


def validate_question(text: str | None, settings: Settings | None = None) -> str:
    t0 = time.perf_counter()
    settings = settings or get_settings()
    cleaned = (text or "").strip()
    if not cleaned:
        raise _block("empty", "")
    if len(cleaned) > settings.max_question_chars:
        raise _block("too_long", cleaned)
    if any(unicodedata.category(c) == "Cc" and c not in _ALLOWED_CONTROL for c in cleaned):
        raise _block("unsupported_content", cleaned)
    findings = scan_text(cleaned)
    if findings:
        raise _block("injection", cleaned, ",".join(sorted({f.rule for f in findings})))
    log_event(get_logger("guards"), "INFO", "question passed", length=len(cleaned),
              ms=round((time.perf_counter() - t0) * 1000, 2))
    return cleaned
