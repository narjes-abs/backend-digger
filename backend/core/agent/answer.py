"""The structured answer: what the model writes (`AgentAnswer`) and what the UI gets (`AnswerData`, docs/contract.md).

The model writes kind, headline, items (label, api_key, detail, missing, replaced_by), warnings, not_covered and
choices. `build_answer` matches each item to a found result and fills the rest (result id, status, sources,
confidence, the 5-item cap), so nothing the UI shows carries a file name. `answer_to_text` is the plain text used for
`token`s, chat memory and evaluation.
"""

import re
from typing import Any, Literal

from pydantic import BaseModel, Field

from core.contracts.chat_events import AnswerData, AnswerItem, ResultData

Kind = Literal["search", "how_to", "question", "clarify", "unrelated", "no_answer"]
MAX_ITEMS = 5
ITEM_KINDS = {"search", "how_to", "question", "no_answer"}  # unrelated and clarify carry no items
NO_SOURCE_KINDS = {"unrelated", "clarify", "no_answer"}
GROUP_LABELS = {"swagger_postman": "Swagger / Postman", "git_scrape": "Git repos", "docs": "Docs",
                "confluence": "Confluence", "jira": "Jira", "service_catalog": "Service catalogue"}
NOT_A_SOURCE = {"suggested"}  # an accepted proposal is not evidence
FILE_NAME = re.compile(r"\b[\w.-]+\.(?:json|ya?ml|md|txt|pdf|tex|py|ts|js|csv)\b", re.IGNORECASE)
LOCAL_PATH = re.compile(r"(?:(?<![\w/])/Users/|\b[A-Za-z]:\\)\S*")


class AgentItem(BaseModel):
    label: str = Field(description="2-6 words naming what this API does here.")
    api_key: str | None = Field(default=None, description="The API exactly as in the results, e.g. 'POST /v2/checkout'. "
                                "Null when there is no API for it.")
    detail: str = Field(default="", description="At most ~12 words: its role in the answer. No file names.")
    missing: bool = Field(default=False, description="True when this API is needed but does not exist in the results.")
    replaced_by: str | None = Field(default=None, description="For a deprecated API: its replacement's api_key when "
                                    "the results name one.")


class AgentAnswer(BaseModel):
    """Your final answer. Call this once, when you are done searching."""

    kind: Kind = Field(description="search: which APIs do X. how_to: ordered steps to build/do something. question: "
                       "about one API or fact. clarify: ambiguous, give choices. unrelated: not about the backend "
                       "APIs. no_answer: searched, nothing relevant.")
    headline: str = Field(description="The answer in one sentence. No greeting, no restating the question.")
    items: list[AgentItem] = Field(default_factory=list, description="At most 5, one API each. how_to: in step order. "
                                   "Empty for clarify and unrelated.")
    warnings: list[str] = Field(default_factory=list, description="Short notes, e.g. that an API is deprecated.")
    not_covered: list[str] = Field(default_factory=list, description="Parts of the question the results do not "
                                   "cover, one short line each.")
    choices: list[str] = Field(default_factory=list, description="clarify only: 2-3 readings of the question.")


# ---- file names ----------------------------------------------------------------------------------------------------

def without_paths(text: str, paths: Any = ()) -> str:
    """`text` with the given API paths blanked out (an API such as `GET /openapi.json` is not a file name)."""
    for p in sorted({p for p in paths if p}, key=len, reverse=True):
        text = text.replace(p, " ")
    return text


def scrub(text: str, paths: Any = ()) -> str:
    """`text` without file names and local paths; the given API paths are kept as they are."""
    keep = sorted({p for p in paths if p}, key=len, reverse=True)
    marks = {}
    for i, p in enumerate(keep):
        mark = f"\x00{i}\x00"
        marks[mark] = p
        text = text.replace(p, mark)
    lines = []
    for line in text.split("\n"):  # line by line, so a multi-line free-text reply keeps its lines
        out = re.sub(r"\(\s*(?:see|in|from|per|source:?)?\s*\)", "", LOCAL_PATH.sub("", FILE_NAME.sub("", line)),
                     flags=re.IGNORECASE)
        lines.append(re.sub(r"\s+([.,;:])", r"\1", " ".join(out.split())))
    out = "\n".join(lines).strip()
    for mark, p in marks.items():
        out = out.replace(mark, p)
    return out


# ---- matching ------------------------------------------------------------------------------------------------------

def norm_key(text: str | None) -> str:
    """Case-insensitive, whitespace-normalised api key ('post  /V2/Checkout/' -> 'post /v2/checkout')."""
    s = " ".join(str(text or "").split()).lower()
    return s[:-1] if len(s) > 1 and s.endswith("/") else s


def _split(key: str) -> tuple[str, str]:
    method, _, path = key.partition(" ")
    return (method, path) if path else ("", method)


def match_results(api_key: str | None, results: list[ResultData], *, allow_suggested: bool = True) -> list[ResultData]:
    """Results for one item's api_key: first by exact api_key, else by method + path (or path alone when the item
    names no method). `allow_suggested=False` ignores accepted proposals (they are not existing APIs)."""
    key = norm_key(api_key)
    if not key:
        return []
    pool = [r for r in results if allow_suggested or r.group not in NOT_A_SOURCE]
    exact = [r for r in pool if norm_key(r.api_key) == key]
    if exact:
        return exact
    method, path = _split(key)
    return [r for r in pool if norm_key(r.path) == path and (not method or norm_key(r.method) == method)]


# ---- replacements ------------------------------------------------------------------------------------------------

PLAIN_API = re.compile(r"^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/\S*$", re.IGNORECASE)


def clean_replaced_by(value: str | None, results: list[ResultData]) -> str | None:
    """A `replaced_by` worth showing: a found API (as the results write it) or a plain `METHOD /path` without file
    names or local paths; anything else (prose, file names) is dropped."""
    text = " ".join(str(value or "").split())
    if not text:
        return None
    found = match_results(text, results)
    if found:
        return found[0].api_key
    if PLAIN_API.match(text) and not FILE_NAME.search(text) and not LOCAL_PATH.search(text):
        return text
    return None


def _replaces_found_deprecated(item: AgentItem, answer: AgentAnswer, results: list[ResultData]) -> bool:
    """The item's own detail or label says it replaces an API that was found and is deprecated."""
    text = f"{item.label} {item.detail}".lower()
    if "replac" not in text:
        return False
    return any(o is not item and o.api_key and any(r.status == "deprecated" for r in match_results(o.api_key, results))
               for o in answer.items)


def fold_replacements(answer: AgentAnswer, results: list[ResultData]) -> AgentAnswer:
    """Clean every `replaced_by` (`clean_replaced_by`) and drop a stand-alone item for a replacement that is not in
    the results: one whose api_key is another item's `replaced_by`, or whose own label / detail says it replaces a
    found deprecated API (then it becomes that item's `replaced_by` when it has none). The replacement is shown on
    the deprecated item; it is not an unknown or missing API."""
    items = [it.model_copy(update={"replaced_by": clean_replaced_by(it.replaced_by, results)}) for it in answer.items]
    answer = answer.model_copy(update={"items": items})
    out: list[AgentItem] = []
    for it in items:
        if it.missing or not it.api_key or match_results(it.api_key, results, allow_suggested=False):
            out.append(it)
            continue
        key = norm_key(it.api_key)
        if any(o is not it and norm_key(o.replaced_by) == key for o in items):
            continue
        if _replaces_found_deprecated(it, answer, results) and clean_replaced_by(it.api_key, results):
            target = next((o for o in items if o is not it and not o.replaced_by and o.api_key and any(
                r.status == "deprecated" for r in match_results(o.api_key, results))), None)
            if target is not None:
                target.replaced_by = clean_replaced_by(it.api_key, results)
            continue
        out.append(it)
    return answer.model_copy(update={"items": out})


def _cap(items: list[AnswerItem]) -> tuple[list[int], int]:
    """Indexes of the items kept under the MAX_ITEMS cap (cut from the end) and how many were cut. Deprecated items
    are never cut, so more than MAX_ITEMS deprecated items all stay."""
    over = max(0, len(items) - MAX_ITEMS)
    cut: set[int] = set()
    for i in range(len(items) - 1, -1, -1):
        if len(cut) < over and items[i].status != "deprecated":
            cut.add(i)
    return [i for i in range(len(items)) if i not in cut], len(cut)


def _mentions(warnings: list[str], item: AnswerItem) -> bool:
    needles = [n for n in (norm_key(item.api_key), item.label.lower().strip()) if n]
    return any(n in " ".join(w.lower().split()) for w in warnings for n in needles)


def build_answer(answer: AgentAnswer, results: list[ResultData], settings: Any = None, *,
                 retrieval_weak: bool = False) -> AnswerData:
    """AnswerData from the model's answer and the turn's results (see module docstring). File names and local paths
    are removed from every text field (found API paths stay). `retrieval_weak`: the searches found nothing strong
    (confidence weak unless an item matched a result)."""
    kind = answer.kind
    paths = [r.path for r in results]
    answer = fold_replacements(answer, results)
    answer = answer.model_copy(update={
        "headline": scrub(answer.headline, paths),
        "items": [it.model_copy(update={"label": scrub(it.label, paths), "detail": scrub(it.detail, paths)})
                  for it in answer.items],
        "warnings": [scrub(w, paths) for w in answer.warnings],
        "not_covered": [scrub(n, paths) for n in answer.not_covered],
        "choices": [scrub(c, paths) for c in answer.choices]})
    items: list[AnswerItem] = []
    found_per_item: list[list[ResultData]] = []
    for it in answer.items if kind not in ("unrelated", "clarify") else []:
        found = match_results(it.api_key, results, allow_suggested=it.missing)
        first = found[0] if found else None
        status = ("deprecated" if any(r.status == "deprecated" for r in found) else first.status) if first else None
        items.append(AnswerItem(label=it.label.strip() or (it.api_key or ""), api_key=it.api_key, detail=it.detail.strip(),
                                missing=it.missing, replaced_by=it.replaced_by, result_id=first.id if first else None,
                                status=status))
        found_per_item.append(found)
    keep, more = _cap(items)
    used = [r for i in keep for r in found_per_item[i]]
    items = [items[i] for i in keep]
    warnings = [w.strip() for w in answer.warnings if w.strip()]
    for it in items:
        if it.status == "deprecated" and not _mentions(warnings, it):
            name = it.api_key or it.label
            warnings.append(f"{name} is deprecated" + (f"; use {it.replaced_by} instead." if it.replaced_by else "."))
    if kind in NO_SOURCE_KINDS:
        groups: list[str] = []
    else:
        groups = [r.group for r in (used if items else results)]
    sources = list(dict.fromkeys(g for g in groups if g not in NOT_A_SOURCE))
    matched = any(it.result_id for it in items)
    weak = kind in ("search", "how_to", "question") and not matched and (retrieval_weak or (not results and not items) or any(it.api_key for it in items))
    return AnswerData(kind=kind, headline=answer.headline.strip(), confidence="weak" if weak else "strong",
                      numbered=kind == "how_to", items=items, more_count=more, warnings=warnings,
                      not_covered=[n.strip() for n in answer.not_covered if n.strip()],
                      choices=[c.strip() for c in answer.choices if c.strip()] if kind == "clarify" else [],
                      sources=sources, feedback=bool(getattr(settings, "feedback_enabled", True)))


# ---- plain text ----------------------------------------------------------------------------------------------------

def group_label(group: str) -> str:
    return GROUP_LABELS.get(group) or re.sub(r"[_-]+", " ", group).strip().capitalize()


def strip_period(text: str) -> str:
    """One trailing period removed (an ellipsis stays), so joined gaps do not read "a.; b."."""
    t = text.strip()
    return t[:-1] if t.endswith(".") and not t.endswith("..") else t


def answer_to_text(data: AnswerData) -> str:
    """Plain text of an answer: headline, one line per item, warnings, gaps, choices and where it was found."""
    lines = [data.headline.strip()] if data.headline.strip() else []
    for i, it in enumerate(data.items, start=1):
        head = f"{i}." if data.numbered else "-"
        line = f"{head} {it.label}"
        if it.api_key:
            line += f": {it.api_key}"
        if it.missing:
            line += " (not an existing API)"
        elif it.status == "deprecated":
            line += " (deprecated)"
        if it.detail:
            line += f" - {it.detail}"
        lines.append(line)
    if data.more_count:
        lines.append(f"+{data.more_count} more on the map.")
    lines += [f"- {c}" for c in data.choices]
    lines += [f"Warning: {w}" for w in data.warnings]
    if data.not_covered:
        lines.append("Not covered: " + "; ".join(strip_period(n) for n in data.not_covered))
    if data.sources:
        lines.append("Found in: " + ", ".join(group_label(g) for g in data.sources))
    return "\n".join(lines)


def first_sentence(text: str, limit: int = 300) -> str:
    """The first sentence of a free-text answer (headline of a wrapped plain-text reply)."""
    flat = " ".join(str(text).split())
    m = re.search(r"(?<=[.!?])\s", flat)
    return (flat[: m.start()] if m else flat)[:limit]


def wrap_text(text: str, results: list[ResultData], settings: Any = None) -> AnswerData:
    """A free-text reply (no structured answer) as an AnswerData: kind question, the first sentence (without file
    names) as headline, no items; sources from the turn's results."""
    sources = list(dict.fromkeys(r.group for r in results if r.group not in NOT_A_SOURCE))
    text = scrub(text, [r.path for r in results])
    return AnswerData(kind="question", headline=first_sentence(text) or "I could not write an answer.",
                      confidence="strong" if results else "weak", sources=sources,
                      feedback=bool(getattr(settings, "feedback_enabled", True)))
