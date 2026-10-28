"""Log filter language: text -> tokens -> AST (plain dicts) -> predicate over parsed entries. Pure, no web code.

Mirrored by frontend/src/features/dev-console/modules/logs/query-lang.ts; both sides are tested with the same
examples in query-cases.json. Grammar (documented for users in docs/design-dev-console.md, section 4.6):

    query  := and ( "OR" and )*          lowest precedence
    and    := unary+                     implicit AND (or the word AND)
    unary  := ("NOT" | "-") unary | "(" query ")" | term
    term   := "phrase" | word | field op value
    op     := ":" "=" "!=" ">" ">=" "<" "<="

Keywords OR, AND, NOT count only in upper case. A "-" negates only at the start of a term. Backslash escapes the next
character (also inside quotes). An unescaped "*" outside quotes is a wildcard. Errors raise QueryError with a 0-based
position, so the API can say where the text is wrong instead of returning a 500.

Time values (`time:-1h`, `time>2026-10-25`) are read by `parse_time_spec` into typed specs (Ago, Day, Span).

AST nodes: {t:"text", v, phrase, wild} {t:"field", f, op, v, wild} {t:"not", c} {t:"and", c:[..]} {t:"or", c:[..]}.
For a wildcard value, `v` keeps `*` for the wildcard and `\\*`, `\\\\` for a literal star or backslash.
"""

import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from core.timeutil import parse_time

Node = dict[str, Any]
Entry = dict[str, Any]
Predicate = Callable[[Entry], bool]

LEVEL_RANK = {"DEBUG": 0, "INFO": 1, "WARN": 2, "ERROR": 3}
_LEVEL_ALIAS = {"WARNING": "WARN", "CRITICAL": "ERROR"}
BUILTIN_FIELDS = ("level", "area", "time", "line")
_FIELD_AT = re.compile(r"([A-Za-z_][\w.-]*)(>=|<=|!=|:|=|>|<)")
_NUMBER = re.compile(r"^-?\d+(?:\.\d+)?$")
_REL_TIME = re.compile(r"^-(\d+)([smhdw])$")
_ISO_TIME = re.compile(r"^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2})(:\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$")
_UNIT = {"s": timedelta(seconds=1), "m": timedelta(minutes=1), "h": timedelta(hours=1), "d": timedelta(days=1), "w": timedelta(weeks=1)}
_STOP = " \t\r\n()"
_TIME_HELP = "Not a time: use -1h, -30m, -7d, now, today, yesterday or an ISO date such as 2026-10-25"


class QueryError(ValueError):
    """A query that cannot be parsed. `pos`/`end` are 0-based offsets into the query text."""

    def __init__(self, message: str, pos: int, end: int | None = None) -> None:
        super().__init__(f"{message} at position {pos + 1}")
        self.message = message
        self.pos = pos
        self.end = pos + 1 if end is None else end


# ---------------------------------------------------------------- tokens

def _read_quoted(text: str, i: int) -> tuple[str, int]:
    out, j = [], i + 1
    while j < len(text):
        c = text[j]
        if c == "\\":
            if j + 1 >= len(text):
                break
            out.append(text[j + 1])
            j += 2
        elif c == '"':
            return "".join(out), j + 1
        else:
            out.append(c)
            j += 1
    raise QueryError("Unclosed quote", i, len(text))


def _read_bare(text: str, i: int) -> tuple[str, bool, int]:
    """A word up to whitespace or a parenthesis -> (value, has_wildcard, end)."""
    parts: list[tuple[str, bool]] = []
    j = i
    while j < len(text) and text[j] not in _STOP:
        c = text[j]
        if c == "\\":
            if j + 1 >= len(text):
                raise QueryError("Dangling backslash", j)
            parts.append((text[j + 1], False))
            j += 2
        else:
            parts.append((c, c == "*"))
            j += 1
    wild = any(w for _, w in parts)
    if not wild:
        return "".join(c for c, _ in parts), False, j
    return "".join("*" if w else "\\" + c if c in "*\\" else c for c, w in parts), True, j


def _tokenize(text: str) -> list[dict[str, Any]]:
    toks: list[dict[str, Any]] = []
    i, n = 0, len(text)
    while i < n:
        c = text[i]
        if c.isspace():
            i += 1
        elif c in "()":
            toks.append({"k": "LP" if c == "(" else "RP", "start": i, "end": i + 1})
            i += 1
        elif c == '"':
            value, end = _read_quoted(text, i)
            toks.append({"k": "TERM", "start": i, "end": end, "v": value, "phrase": True, "wild": False})
            i = end
        elif c == "-":
            if i + 1 >= n or text[i + 1].isspace():
                raise QueryError("Nothing to negate", i)
            toks.append({"k": "NEG", "start": i, "end": i + 1})
            i += 1
        else:
            m = _FIELD_AT.match(text, i)
            if m:
                toks.append(_field_token(text, m, i))
                i = toks[-1]["end"]
                continue
            value, wild, end = _read_bare(text, i)
            word = text[i:end]
            kind = word if word in ("OR", "AND", "NOT") else "TERM"
            toks.append({"k": kind, "start": i, "end": end, "v": value, "phrase": False, "wild": wild})
            i = end
    return toks


def _field_token(text: str, m: re.Match[str], start: int) -> dict[str, Any]:
    name, op = m.group(1), m.group(2)
    op_start, vstart = m.start(2), m.end()
    if vstart >= len(text) or text[vstart] in _STOP:
        raise QueryError(f"Missing value after '{name}{op}'", op_start, vstart)
    if text[vstart] == '"':
        value, end = _read_quoted(text, vstart)
        wild = False
    else:
        value, wild, end = _read_bare(text, vstart)
    tok = {"k": "FIELD", "start": start, "end": end, "f": name, "op": op, "v": value, "wild": wild, "op_start": op_start, "vstart": vstart}
    _check_field(tok)
    return tok


# ---------------------------------------------------------------- field rules

def _norm_level(value: str) -> str:
    up = value.upper()
    return _LEVEL_ALIAS.get(up, up)


def _check_field(tok: dict[str, Any]) -> None:
    name, op, value, wild = tok["f"].lower(), tok["op"], tok["v"], tok["wild"]
    compare = op in (">", ">=", "<", "<=")
    if name == "level":
        if not wild and _norm_level(value) not in LEVEL_RANK:
            raise QueryError(f"Unknown level '{value}' (use debug, info, warn or error)", tok["vstart"], tok["end"])
        if compare and wild:
            raise QueryError("A level comparison needs a level name, not a wildcard", tok["vstart"], tok["end"])
    elif name == "area":
        if compare:
            raise QueryError("area only supports :, = and !=", tok["op_start"], tok["vstart"])
    elif name == "time":
        if wild or parse_time_spec(value) is None:
            raise QueryError(_TIME_HELP, tok["vstart"], tok["end"])
    elif compare and not _NUMBER.match(value):
        raise QueryError(f"'{op}' needs a number, got '{value}'", tok["vstart"], tok["end"])
    if name == "line" and not wild and not _NUMBER.match(value):
        raise QueryError(f"'{tok['f']}' needs a number, got '{value}'", tok["vstart"], tok["end"])


# ---------------------------------------------------------------- parser

class _Parser:
    def __init__(self, toks: list[dict[str, Any]], length: int) -> None:
        self.toks, self.i, self.length = toks, 0, length

    def peek(self) -> dict[str, Any] | None:
        return self.toks[self.i] if self.i < len(self.toks) else None

    def next(self) -> dict[str, Any]:
        tok = self.toks[self.i]
        self.i += 1
        return tok

    def _ends_term(self) -> bool:
        nxt = self.peek()
        return nxt is None or nxt["k"] in ("RP", "OR", "AND")

    def or_(self) -> Node:
        parts = [self.and_()]
        while (tok := self.peek()) and tok["k"] == "OR":
            self.next()
            if self._ends_term():
                raise QueryError("Expected a term after OR", tok["start"], tok["end"])
            parts.append(self.and_())
        return parts[0] if len(parts) == 1 else {"t": "or", "c": parts}

    def and_(self) -> Node:
        items: list[Node] = []
        while (tok := self.peek()) and tok["k"] not in ("OR", "RP"):
            if tok["k"] == "AND":
                if not items:
                    raise QueryError("AND needs a term before it", tok["start"], tok["end"])
                self.next()
                if self._ends_term():
                    raise QueryError("Expected a term after AND", tok["start"], tok["end"])
                continue
            items.append(self.unary())
        if not items:
            tok = self.peek()
            if tok is None:
                raise QueryError("Expected a term", self.length)
            if tok["k"] == "OR":
                raise QueryError("OR needs a term before it", tok["start"], tok["end"])
            raise QueryError("Unmatched ')'", tok["start"], tok["end"])
        return items[0] if len(items) == 1 else {"t": "and", "c": items}

    def unary(self) -> Node:
        tok = self.next()
        kind = tok["k"]
        if kind in ("NOT", "NEG"):
            if self._ends_term():
                raise QueryError("Expected a term after NOT" if kind == "NOT" else "Nothing to negate", tok["start"], tok["end"])
            return {"t": "not", "c": self.unary()}
        if kind == "LP":
            nxt = self.peek()
            if nxt and nxt["k"] == "RP":
                raise QueryError("Empty parentheses", tok["start"], nxt["end"])
            node = self.or_()
            close = self.peek()
            if not close or close["k"] != "RP":
                raise QueryError("Missing ')' to close this '('", tok["start"], tok["end"])
            self.next()
            return node
        if kind == "FIELD":
            return {"t": "field", "f": tok["f"], "op": tok["op"], "v": tok["v"], "wild": tok["wild"]}
        return {"t": "text", "v": tok["v"], "phrase": tok["phrase"], "wild": tok["wild"]}


def parse_query(text: str) -> Node | None:
    """Query text -> AST; None for an empty query (matches everything). Raises QueryError."""
    toks = _tokenize(text)
    if not toks:
        return None
    parser = _Parser(toks, len(text))
    node = parser.or_()
    if (tok := parser.peek()) is not None:
        raise QueryError("Unmatched ')'", tok["start"], tok["end"])
    return node


# ---------------------------------------------------------------- evaluation

def _glob_parts(pattern: str) -> list[str]:
    """A wildcard value -> its lower-cased literal pieces between unescaped stars (empty pieces kept, so a leading
    or trailing star and repeated stars show up as empty strings)."""
    pieces, cur, i = [], [], 0
    while i < len(pattern):
        c = pattern[i]
        if c == "\\" and i + 1 < len(pattern):
            cur.append(pattern[i + 1])
            i += 2
        elif c == "*":
            pieces.append("".join(cur))
            cur = []
            i += 1
        else:
            cur.append(c)
            i += 1
    pieces.append("".join(cur))
    return [p.lower() for p in pieces]


def _glob_matcher(pattern: str, *, full: bool) -> Callable[[str], bool]:
    """Case-insensitive wildcard match in linear time: the literal pieces must appear in order (`full`: the whole
    text, so the first piece is a prefix and the last a suffix unless the pattern starts or ends with `*`). A regex
    with one `.*` per star backtracks without bound on long texts."""
    raw = _glob_parts(pattern)
    pieces, lead, trail = [p for p in raw if p], raw[0] == "" and len(raw) > 1, raw[-1] == "" and len(raw) > 1
    if len(raw) == 1:
        whole = raw[0]
        return (lambda text: text.lower() == whole) if full else (lambda text: whole in text.lower())

    def match(text: str) -> bool:
        low = text.lower()
        pos, end = 0, len(low)
        rest = pieces
        if full and rest and not lead:
            if not low.startswith(rest[0]):
                return False
            pos, rest = len(rest[0]), rest[1:]
        if full and rest and not trail:
            if not low.endswith(rest[-1]) or end - len(rest[-1]) < pos:
                return False
            end, rest = end - len(rest[-1]), rest[:-1]
        for piece in rest:
            at = low.find(piece, pos, end)
            if at < 0:
                return False
            pos = at + len(piece)
        return True

    return match


@dataclass(frozen=True)
class Ago:
    """A point in time `delta` before now: -1h, now."""

    delta: timedelta


@dataclass(frozen=True)
class Day:
    """A calendar day (UTC) relative to now's: today (days_back 0) or yesterday."""

    days_back: int


@dataclass(frozen=True)
class Span:
    """A fixed stretch [lo, hi): an ISO day, minute, second or millisecond."""

    lo: datetime
    hi: datetime


TimeSpec = Ago | Day | Span


def parse_time_spec(value: str) -> TimeSpec | None:
    """Text of a `time` field -> typed spec; None if it is not a time."""
    if value == "now":
        return Ago(timedelta(0))
    if value in ("today", "yesterday"):
        return Day(int(value == "yesterday"))
    try:
        if m := _REL_TIME.match(value):
            delta = _UNIT[m.group(2)] * int(m.group(1))
            datetime.now(UTC) - delta
            return Ago(delta)
        if m := _ISO_TIME.match(value):
            when = parse_time(value)
            if when is None:
                return None
            if m.group(2) is None:
                return Span(when, when + timedelta(days=1))
            size = timedelta(minutes=1) if m.group(3) is None else timedelta(milliseconds=1) if "." in m.group(3) else timedelta(seconds=1)
            return Span(when, when + size)
    except OverflowError:
        return None
    return None


def _time_predicate(op: str, spec: TimeSpec, now: datetime) -> Predicate:
    """Compare an entry's time with a spec. An entry whose time cannot be read matches no time comparison."""
    if isinstance(spec, Ago):  # a point in time: -1h, now
        point = now - spec.delta
        table: dict[str, Callable[[datetime], bool]] = {
            ":": lambda m: m >= point, "=": lambda m: m >= point, "!=": lambda m: m < point,
            ">": lambda m: m > point, ">=": lambda m: m >= point, "<": lambda m: m < point, "<=": lambda m: m <= point,
        }
    else:  # a span: a day, a minute, a second
        if isinstance(spec, Day):
            lo = now.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=spec.days_back)
            hi = lo + timedelta(days=1)
        else:
            lo, hi = spec.lo, spec.hi
        table = {
            ":": lambda m: lo <= m < hi, "=": lambda m: lo <= m < hi, "!=": lambda m: not lo <= m < hi,
            ">": lambda m: m >= hi, ">=": lambda m: m >= lo, "<": lambda m: m < lo, "<=": lambda m: m < hi,
        }
    test = table[op]

    def matches(e: Entry) -> bool:
        m = e.get("moment")
        m = m if isinstance(m, datetime) else parse_time(e.get("time"))
        return m is not None and test(m)

    return matches


def _field_predicate(node: Node, now: datetime) -> Predicate:
    name, op, value, wild = node["f"], node["op"], node["v"], node["wild"]
    lname = name.lower()
    rx = _glob_matcher(value, full=True) if wild else None
    negate = op == "!="
    equal = op in (":", "=", "!=")

    def wrap(positive: Predicate) -> Predicate:
        return (lambda e: not positive(e)) if negate else positive

    if lname == "time":
        spec = parse_time_spec(value)
        assert spec is not None  # checked when the query was parsed
        return _time_predicate(op, spec, now)
    if lname == "level":
        if rx is not None:
            return wrap(lambda e: rx(e["level"]))
        want = LEVEL_RANK[_norm_level(value)]
        rank = lambda e: LEVEL_RANK.get(e["level"], -1)
        cmp = {">": lambda r: r > want, ">=": lambda r: r >= want, "<": lambda r: r < want, "<=": lambda r: r <= want}
        return wrap(lambda e: rank(e) == want) if equal else (lambda e: cmp[op](rank(e)))
    if lname == "area":
        if rx is not None:
            return wrap(lambda e: rx(e["area"]))
        return wrap(lambda e: e["area"].lower() == value.lower())

    def lookup(e: Entry) -> str | None:
        if lname == "line":
            return str(e.get("line", ""))
        return e["fields"].get(name)

    if equal:
        def positive(e: Entry) -> bool:
            got = lookup(e)
            if got is None:
                return False
            if rx is not None:
                return rx(got)
            if _NUMBER.match(got) and _NUMBER.match(value):
                return float(got) == float(value)
            return got.lower() == value.lower()
        return wrap(positive)

    want_num = float(value)
    ops: dict[str, Callable[[float], bool]] = {">": lambda x: x > want_num, ">=": lambda x: x >= want_num, "<": lambda x: x < want_num, "<=": lambda x: x <= want_num}

    def compare(e: Entry) -> bool:
        got = lookup(e)
        return got is not None and bool(_NUMBER.match(got)) and ops[op](float(got))
    return compare


def compile_query(node: Node | None, now: datetime | None = None) -> Predicate:
    """AST -> predicate(entry). `now` fixes what -1h and today mean (default: the current time, UTC)."""
    when = (now or datetime.now(UTC)).astimezone(UTC)

    def build(n: Node) -> Predicate:
        kind = n["t"]
        if kind == "and":
            parts = [build(c) for c in n["c"]]
            return lambda e: all(p(e) for p in parts)
        if kind == "or":
            parts = [build(c) for c in n["c"]]
            return lambda e: any(p(e) for p in parts)
        if kind == "not":
            inner = build(n["c"])
            return lambda e: not inner(e)
        if kind == "field":
            return _field_predicate(n, when)
        needle = n["v"]
        if n["wild"]:
            rx = _glob_matcher(needle, full=False)
            return lambda e: rx(e["message"])
        low = needle.lower()
        return lambda e: low in e["message"].lower()

    return build(node) if node else (lambda _e: True)


def make_predicate(query: str | None, now: datetime | None = None) -> Predicate | None:
    """Query text -> predicate, or None for an empty query. Raises QueryError."""
    if not query or not query.strip():
        return None
    return compile_query(parse_query(query), now)
