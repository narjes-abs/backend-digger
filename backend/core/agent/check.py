"""Answer check (pure): is the model's structured answer grounded in the turn's results?

Each failed rule gives a reason and a phase. Generation reasons (the model wrote something wrong) win over
retrieval reasons (the searches found nothing strong), because a generation retry is cheaper and the retrieval
retry regenerates anyway. `notes` are the exact error lines the retry prompt shows the model.
"""

from dataclasses import dataclass, field
from typing import Any, Literal

from core.agent.answer import (
    FILE_NAME,
    LOCAL_PATH,
    AgentAnswer,
    fold_replacements,
    match_results,
    without_paths,
)
from core.contracts.chat_events import ResultData

Phase = Literal["retrieval", "generation"]
GENERATION = ("unknown_api", "file_name", "items_on_unrelated", "no_choices")
RETRIEVAL = ("weak_results",)
RETRIEVAL_TOOLS = ("search_knowledge_base", "find_api", "who_owns", "suggest_missing_api")
# answers of these tools are not hits: an answer built only from them is not checked against retrieval results
MODEL_KNOWLEDGE_TOOLS = ("ask_llm", "list_sources")



@dataclass
class RetrievalSignals:
    """What the tools reported this turn: how many hits were strong (not weak), and whether anything was searched."""

    strong_hits: int = 0
    searched: bool = False


@dataclass
class CheckResult:
    ok: bool
    phase: Phase | None = None
    reasons: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


def signals_from_tools(tool_results: list[tuple[str, dict[str, Any]]]) -> RetrievalSignals:
    """Strong hits across the retrieval tool results (a hit is strong when `weak` is false; `find_api` matches are
    exact, so strong; a search with `no_good_match` counts none)."""
    out = RetrievalSignals()
    for name, res in tool_results:
        if name not in RETRIEVAL_TOOLS:
            continue
        out.searched = True
        if name == "search_knowledge_base" and res.get("no_good_match"):
            continue
        if name == "find_api":
            out.strong_hits += len(res.get("results") or [])
            continue
        items = res.get("results") or res.get("near_apis") or [e for t in res.get("teams") or [] for e in t.get("evidence") or []]
        out.strong_hits += sum(1 for it in items if isinstance(it, dict) and not it.get("weak"))
    return out


def model_knowledge_only(tools: list[str]) -> bool:
    """True when this turn called tools and every one of them was `ask_llm` / `list_sources` (no document search)."""
    return bool(tools) and all(t in MODEL_KNOWLEDGE_TOOLS for t in tools)


def _texts(answer: AgentAnswer) -> list[str]:
    return [answer.headline, *(it.label for it in answer.items), *(it.detail for it in answer.items),
            *(it.replaced_by or "" for it in answer.items), *answer.warnings, *answer.not_covered, *answer.choices]


def check_answer(answer: AgentAnswer, results: list[ResultData], signals: RetrievalSignals | None = None) -> CheckResult:
    """Check one answer; see the module docstring for the rules and their phases."""
    signals = signals or RetrievalSignals(strong_hits=len(results), searched=bool(results))
    reasons: list[str] = []
    notes: list[str] = []
    # a replacement named only in a deprecation note (as `replaced_by`, or as its own item that replaces a found
    # deprecated API) is not an unknown API: it is folded into the deprecated item first
    unknown = [it.api_key for it in fold_replacements(answer, results).items
               if not it.missing and it.api_key and not match_results(it.api_key, results, allow_suggested=False)]
    if unknown:
        reasons.append("unknown_api")
        notes += [f"Your answer named `{k}`, which is not in the results; remove it or mark it missing." for k in unknown]
    paths = [r.path for r in results]  # e.g. GET /openapi.json is an API, not a file
    texts = [without_paths(t or "", paths) for t in _texts(answer)]
    names = sorted({m.group(0) for t in texts for rx in (FILE_NAME, LOCAL_PATH) for m in rx.finditer(t)})
    if names:
        reasons.append("file_name")
        notes.append("Your answer contains file names or paths (" + ", ".join(f"`{n}`" for n in names[:5])
                     + "); never write file names, paths or document titles.")
    if answer.kind in ("unrelated", "clarify") and answer.items:
        reasons.append("items_on_unrelated")
        notes.append(f"An answer of kind `{answer.kind}` must have no items.")
    if answer.kind == "clarify" and len([c for c in answer.choices if c.strip()]) < 2:
        reasons.append("no_choices")
        notes.append("An answer of kind `clarify` needs 2 or 3 choices.")
    if answer.kind in ("search", "how_to", "question") and signals.strong_hits == 0:
        reasons.append("weak_results")
        notes.append("The results are weak or empty; if they do not answer the question, use kind `no_answer`.")
    if not reasons:
        return CheckResult(ok=True)
    phase: Phase = "generation" if any(r in GENERATION for r in reasons) else "retrieval"
    return CheckResult(ok=False, phase=phase, reasons=reasons, notes=notes)
