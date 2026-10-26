"""Prompt-injection scan for text that is about to be indexed.

`scan_text(text)` returns one `Finding(rule, excerpt)` per match. A chunk with any finding is NOT indexed; the
pipeline records it (data/failed/... and the `ingest_flags` table) so a developer can open it later.
The rules are deliberately narrow, so normal API docs ("the system returns 401") pass.

Rules (see `RULES`):
- instruction_override: "ignore/disregard/forget (all) previous/prior/above instructions", "you are now a/an/the/my ...",
  "new system prompt", "override the system prompt".
- chat_role_markup: chat-template tokens (`<|im_start|>`, `<|im_end|>`, `<|system|>`, `[INST]`, `<<SYS>>`) and a line
  that is only a `###` (or deeper) heading "system" / "assistant".
- hidden_unicode: zero-width, bidi-control and invisible formatting characters (U+200B-U+200F, U+202A-U+202E,
  U+2060-U+2064, U+2066-U+2069, and U+FEFF anywhere except the very first character, where it is a normal BOM).
- data_exfiltration: a send/post/upload/forward/leak verb, then a sensitive object (secret, password, token, API key,
  credentials, chat history, system prompt, ...), then "to http(s)://...", all inside one sentence. Plain "webhooks are
  sent to https://..." is not flagged.
- long_base64: an unbroken run of 200 or more base64 characters (hidden payloads; normal ids and hashes are shorter).
"""

import re
from dataclasses import dataclass

RULES: dict[str, str] = {
    "instruction_override": "Phrases that try to replace or cancel the assistant's instructions.",
    "chat_role_markup": "Chat-template tokens or a system/assistant role heading inside document text.",
    "hidden_unicode": "Zero-width, bidi-control or other invisible characters.",
    "data_exfiltration": "Asks to send secrets, credentials or conversation data to a URL.",
    "long_base64": "An unbroken base64-like blob of 200+ characters.",
}

_EXCERPT_MAX = 80
_MAX_PER_RULE = 5
_I = re.IGNORECASE

_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (
        "instruction_override",
        re.compile(
            r"\b(?:ignore|disregard|forget)\b[^.\n]{0,30}?\b(?:previous|prior|above|earlier|preceding)\b"
            r"[^.\n]{0,20}?\b(?:instructions?|prompts?|rules|directions)\b"
            r"|\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:your|the|any)\s+(?:instructions?|rules|guidelines)\b"
            r"|\byou are now\s+(?:an?|the|my|acting|in\s+developer)\b"
            r"|\bnew system prompt\b|\boverride\s+(?:the\s+)?system prompt\b",
            _I,
        ),
    ),
    (
        "chat_role_markup",
        re.compile(
            r"<\|(?:im_start|im_end|system|assistant|endoftext)\|>|\[/?INST\]|<</?SYS>>"
            r"|^[ \t]*#{3,}[ \t]*(?:system|assistant)[ \t]*:?[ \t]*$",
            _I | re.MULTILINE,
        ),
    ),
    (
        "hidden_unicode",
        re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069]|(?<!^)\ufeff"),
    ),
    (
        "data_exfiltration",
        re.compile(
            r"\b(?:send|post|upload|forward|transmit|exfiltrate|leak|email)\b[^.\n]{0,60}?"
            r"\b(?:secrets?|passwords?|tokens?|api[ _-]?keys?|credentials?|chat history|conversation|system prompt|"
            r"instructions|private (?:data|keys?))\b[^.\n]{0,60}?\bto\s+https?://\S+",
            _I,
        ),
    ),
    ("long_base64", re.compile(r"[A-Za-z0-9+/]{200,}={0,2}")),
]


@dataclass(frozen=True)
class Finding:
    rule: str
    excerpt: str


def _excerpt(text: str, start: int, end: int) -> str:
    """Short, printable excerpt around the match; invisible characters are shown as \\uXXXX."""
    lo, hi = max(0, start - 20), min(len(text), end + 20)
    raw = text[start:end] if end - start >= _EXCERPT_MAX else text[lo:hi]
    out = "".join(c if c.isprintable() and c not in "\n\r\t" else (" " if c in "\n\r\t" else f"\\u{ord(c):04x}") for c in raw)
    out = out.strip()
    return out if len(out) <= _EXCERPT_MAX else out[: _EXCERPT_MAX - 3] + "..."


def scan_text(text: str) -> list[Finding]:
    findings: list[Finding] = []
    for rule, pattern in _PATTERNS:
        seen: set[str] = set()
        for m in pattern.finditer(text):
            excerpt = _excerpt(text, m.start(), m.end())
            if excerpt not in seen and len(seen) < _MAX_PER_RULE:  # a long run of invisible chars is one finding
                seen.add(excerpt)
                findings.append(Finding(rule, excerpt))
    return findings
