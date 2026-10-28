"""Mask secrets in text before it is written to a log line."""

import re

MASK = "***"

# (pattern, replacement); order matters: header/key=value forms first, bare tokens after.
_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"(?i)\b(authorization\s*[:=]\s*)(?:bearer\s+|basic\s+)?[^\s\"']+(?:\s+[A-Za-z0-9._~+/=-]{8,})?"), r"\1" + MASK),
    (re.compile(r"(?i)\b(bearer\s+)[A-Za-z0-9._~+/=-]+"), r"\1" + MASK),
    (re.compile(r"(?i)\b(api[_-]?key\s*[:=]\s*)(\"[^\"]*\"|'[^']*'|[^\s,;&\"']+)"), r"\1" + MASK),
    (re.compile(r"\bsk-(?:or-)?[A-Za-z0-9_-]{6,}"), MASK),
]


def redact(text: str) -> str:
    """Return text with API keys, bearer tokens, Authorization headers and the live key masked, and the home and
    repo folders of this machine replaced (`~`, `<repo>`)."""
    if not text:
        return text
    try:
        from core.config import get_settings

        live = get_settings().openrouter_api_key
    except Exception:  # noqa: BLE001 - logging must never fail because of settings
        live = ""
    if live and len(live) >= 4:
        text = text.replace(live, MASK)
    for pattern, repl in _PATTERNS:
        text = pattern.sub(repl, text)
    from core.privacy import scrub  # lazy: core.config is imported by the logging setup

    return scrub(text)
