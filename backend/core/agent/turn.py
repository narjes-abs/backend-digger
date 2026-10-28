"""One answer turn, after query translation: the agent stream mapped to events (`stream_answer`), then the answer
check with its retries (`check_and_retry`) and the earlier results the answer points to (`carry_results`). Each
takes the runtime as an argument; `chat()` (core/agent/chat.py) orchestrates them. See docs/agent-module.md.

Turn state lives with the code that changes it: `Emitter` numbers the events and records the steps, `Found` holds
what the tools found (plus the conversation's earlier results), `Tokens` the usage; the check returns an `Outcome`.
"""

import contextvars
import json
import time
from collections.abc import Generator, Iterator
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from dataclasses import dataclass, field
from typing import Any, Literal

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from langgraph.errors import GraphRecursionError
from pydantic import BaseModel, Field, create_model

from core.agent import results as R
from core.agent.answer import (
    AgentAnswer,
    AgentItem,
    answer_to_text,
    build_answer,
    fold_replacements,
    group_label,
    match_results,
    scrub,
    wrap_text,
)
from core.agent.check import CheckResult, check_answer, signals_from_tools
from core.agent.runtime import AgentRuntime
from core.config import Settings
from core.contracts.chat_events import (
    AnswerCheck,
    AnswerData,
    ChatEvent,
    ResultData,
    ResultEvent,
    SourceEvent,
    StatusData,
    StatusEvent,
    ToolCallData,
    ToolCallEvent,
    ToolResultData,
    ToolResultEvent,
)
from core.llm.fallback import FallbackChatModel
from core.llm.policy import ModelUnavailable
from core.logs import get_logger, log_event

TOOL_LABELS = {
    "search_knowledge_base": "Searching the knowledge base",
    "find_api": "Looking up the endpoint",
    "who_owns": "Finding the owning team",
    "suggest_missing_api": "Checking what is missing",
}
TOOL_STEPS = {"search_knowledge_base": "search", "find_api": "lookup", "who_owns": "owner", "suggest_missing_api": "gaps"}
RETRIEVAL_TOOLS = set(TOOL_LABELS)
SCHEMA_TOOL = AgentAnswer.__name__  # the structured final answer arrives as a call of this "tool"
RETRY_SECONDS = 10  # about what one retry takes (measured live: 10-23 s); no retry starts with less than this left
MIN_RETRY_TIMEOUT_S = 4.0  # the retry's model call gets the rest of the time budget, but at least this
UNSURE = "I couldn't confirm an answer from your sources."


class RetryTimeout(Exception):
    """The retry's model call did not finish within the rest of the time budget."""


class RetryQueries(BaseModel):
    queries: list[str] = Field(default_factory=list, description="1 or 2 search queries for the question, worded "
                               "differently from before: synonyms, or the exact METHOD /path when the question names one.")


# ---- turn state ----------------------------------------------------------------------------------------------------

@dataclass
class Emitter:
    """Numbers the turn's events (`seq`) and records the steps sent as `status` events (one `turn` log line lists them)."""

    session_id: str
    seq: int = 0
    steps: list[str] = field(default_factory=list)

    def step(self, stage: str, step: str, label: str) -> Any:
        """A `status` event for one step of the turn; a step already announced is not repeated back to back."""
        if not self.steps or self.steps[-1] != step:
            self.steps.append(step)
        return self.ev(StatusEvent, StatusData(stage=stage, step=step, label=label))

    def ev(self, cls: type, data: Any) -> Any:
        event = cls(session_id=self.session_id, seq=self.seq, data=data)
        self.seq += 1
        return event


@dataclass
class Tokens:
    """Token usage of the turn (`done.usage`); `crag_*` is the part spent by the CRAG model (the answer check's retry)."""

    input: int = 0
    output: int = 0
    crag_input: int = 0
    crag_output: int = 0

    def add(self, usage: dict | None) -> None:
        usage = usage or {}
        self.input += int(usage.get("input_tokens", 0))
        self.output += int(usage.get("output_tokens", 0))

    def add_crag(self, out: Any) -> Any:
        """Add the tokens of one structured-output call of the answer check's retry (CRAG model) made with
        `include_raw=True` and return the parsed object. Stand-ins that ignore `include_raw` return the parsed object
        itself (no tokens)."""
        if isinstance(out, dict) and "raw" in out and "parsed" in out:
            usage = getattr(out["raw"], "usage_metadata", None) or {}
            tin, tout = int(usage.get("input_tokens", 0)), int(usage.get("output_tokens", 0))
            self.input += tin
            self.output += tout
            self.crag_input += tin
            self.crag_output += tout
            if out["parsed"] is None and out.get("parsing_error") is not None:
                raise out["parsing_error"]  # as without include_raw: the caller logs it and keeps what it has
            return out["parsed"]
        return out


@dataclass
class Found:
    """What this turn's tools found, and the conversation's earlier results (`earlier`, a follow-up may answer from
    them): the tools called, their ok results, the `result` / `source` ids already sent."""

    earlier: list[ResultData] = field(default_factory=list)
    tools: list[str] = field(default_factory=list)
    tool_results: list[tuple[str, dict]] = field(default_factory=list)
    results: list[ResultData] = field(default_factory=list)
    seen_sources: set[str] = field(default_factory=set)
    seen_results: set[str] = field(default_factory=set)
    used_retrieval: bool = False

    def pool(self) -> list[ResultData]:
        """Results an answer may point to: this turn's, then the earlier ones of the conversation (a follow-up such as
        "what does it return?" is answered from them without a new search)."""
        ids = {r.id for r in self.results}
        return self.results + [r for r in self.earlier if r.id not in ids]

    def signals(self) -> Any:
        """Retrieval signals of this turn; a turn that did not search at all counts the conversation's earlier results."""
        signals = signals_from_tools(self.tool_results)
        if not signals.searched:
            signals.strong_hits = len(self.pool())
        return signals

    def retry_results(self, answer: AgentAnswer, settings: Settings) -> list[ResultData]:
        """The results a generation retry works from: this turn's strong results (score >= min_similarity) plus the
        results the answer's items matched (also from earlier turns); weak and unrelated earlier ones are dropped.
        Falls back to all known results when that leaves nothing."""
        pool = self.pool()
        matched = {r.id for it in answer.items if it.api_key for r in match_results(it.api_key, pool)}
        turn_ids = {r.id for r in self.results}
        floor = float(getattr(settings, "min_similarity", 0.0) or 0.0)
        kept = [r for r in pool if r.id in matched or (r.id in turn_ids and r.score >= floor)]
        return kept or pool

    def digest(self, drop_weak: bool, limit: int = 6000) -> str:
        """The collected tool results as lines for the fallback answer's prompt (weak hits left out when `drop_weak`)."""
        lines = []
        for name, res in self.tool_results:
            items = res.get("results") or res.get("near_apis") or [e for t in res.get("teams", []) for e in t.get("evidence", [])]
            for it in [i for i in items if not (drop_weak and i.get("weak"))][:8]:
                lines.append(f"[{name}] {it.get('api_key') or '-'} | weak={it.get('weak')} | {str(it.get('snippet', ''))[:200]}")
        return "\n".join(lines)[:limit]


@dataclass
class Turn:
    """One answer turn's state, by owner (see the module docstring); `started` begins its time budget."""

    events: Emitter
    found: Found = field(default_factory=Found)
    tokens: Tokens = field(default_factory=Tokens)
    started: float = field(default_factory=time.perf_counter)


@dataclass
class Draft:
    """What the agent stream left: the structured answer, or else the free text the model wrote."""

    structured: AgentAnswer | None = None
    text: str = ""


@dataclass
class Outcome:
    """The checked answer: what is sent (`final`, its plain `text`) and the check's result."""

    final: AnswerData | None = None
    text: str = ""
    check: AnswerCheck | None = None


# ---- the agent stream ----------------------------------------------------------------------------------------------

def stream_answer(turn: Turn, runtime: AgentRuntime, content: str, config: dict, question: str,
                  drop_weak: bool) -> Generator[ChatEvent, None, Draft]:
    """Run the agent on `content` (the question with this turn's context) and send its tool calls, tool results,
    sources and results as events. When the step limit is hit, or the tool round ends without an answer, answer
    from the collected results instead (`drop_weak`: weak hits stay out of that prompt). Returns the draft."""
    found, out = turn.found, turn.events
    structured: AgentAnswer | None = None
    parts: list[str] = []  # free text the model wrote (used only without a structured answer)
    started: dict[str, tuple[float, str, dict]] = {}
    try:
        # "messages" keeps the model streaming (the main's stall timeout is per chunk, not per answer); the free text
        # is taken from each finished model message in "updates", so a main that failed mid-stream (the backup then
        # answered) leaves no partial text behind
        for mode, data in runtime.agent.stream({"messages": [HumanMessage(content=content)]}, config,
                                               stream_mode=["messages", "updates"]):
            if mode == "messages":
                continue
            for node, update in (data or {}).items():
                if not isinstance(update, dict):
                    continue
                if node == "model" and update.get("structured_response") is not None:
                    structured = _as_answer(update["structured_response"])
                for msg in update.get("messages", []):
                    if node == "model" and isinstance(msg, AIMessage):
                        if str(msg.text):  # kept for the free-text fallback; the answer is sent after the check
                            parts.append(str(msg.text))
                        turn.tokens.add(msg.usage_metadata)
                        for call in msg.tool_calls:
                            if call["name"] == SCHEMA_TOOL:
                                continue
                            started[call["id"]] = (time.perf_counter(), call["name"], call["args"])
                            found.tools.append(call["name"])
                            yield out.step("calling_tool", TOOL_STEPS.get(call["name"], "search"),
                                           TOOL_LABELS.get(call["name"], f"Calling {call['name']}"))
                            yield out.ev(ToolCallEvent, ToolCallData(call_id=call["id"], name=call["name"], args=call["args"]))
                    elif node == "tools" and isinstance(msg, ToolMessage):
                        yield from _tool_events(turn, msg, started, runtime.keyword)
                if node == "tools":  # the model now reads what the tools found
                    yield out.step("thinking", "compare", "Comparing the results")
    except GraphRecursionError:
        if not found.tool_results:
            raise
        log_event(get_logger("agent"), "WARN", "step limit reached, answering from collected results", session=out.session_id)
        return Draft(None, _fallback_answer(turn, question, runtime.llm, drop_weak))
    if structured is None and not "".join(parts).strip() and found.tool_results:
        log_event(get_logger("agent"), "WARN", "no answer after the tool round, answering from collected results",
                  session=out.session_id)
        return Draft(None, _fallback_answer(turn, question, runtime.llm, drop_weak))
    return Draft(structured, "".join(parts))


def _as_answer(raw: Any) -> AgentAnswer | None:
    try:
        return raw if isinstance(raw, AgentAnswer) else AgentAnswer.model_validate(
            raw.model_dump() if isinstance(raw, BaseModel) else raw)
    except Exception:  # noqa: BLE001  a malformed answer falls back to the free text
        return None


def tool_content(msg: ToolMessage) -> tuple[bool, dict[str, Any]]:
    """(ok, the tool's full result). After corrective RAG grading the content is what the model read (weak hits
    left out) and the `artifact` holds the full result: events and the answer check use the full one."""
    if isinstance(getattr(msg, "artifact", None), dict):
        data = dict(msg.artifact)
        return getattr(msg, "status", "success") != "error" and data.get("ok", True) is not False, data
    text = msg.content if isinstance(msg.content, str) else json.dumps(msg.content, default=str)
    try:
        data = json.loads(text)
    except ValueError:
        data = {"text": text}
    if not isinstance(data, dict):
        data = {"value": data}
    ok = getattr(msg, "status", "success") != "error" and data.get("ok", True) is not False
    if not ok and "error" not in data:
        data["error"] = text[:300]
    return ok, data


def _fallback_answer(turn: Turn, question: str, llm: Any, drop_weak: bool) -> str:
    """The step limit was hit: answer from the tool results already collected (a model call without tools; if that
    fails, a plain list of what was found), never just an error. The text is sent after the check, like any answer."""
    digest = turn.found.digest(drop_weak)
    parts: list[str] = []
    if llm is not None:
        try:
            msgs = [SystemMessage(content="Answer the developer's question about backend APIs using ONLY the search "
                                          "results below. Name each API exactly as written. Never write file names or paths. "
                                          "Skip weak results. If they do not answer it, say the knowledge base has no answer. "
                                          "Be concise; no greeting."),
                    HumanMessage(content=f"Question: {question}\n\nSearch results:\n{digest}")]
            for chunk in llm.stream(msgs):
                text = str(chunk.text)
                if text:
                    parts.append(text)
                turn.tokens.add(getattr(chunk, "usage_metadata", None))
        except Exception as exc:  # noqa: BLE001
            get_logger("agent").warning("fallback answer failed: %s: %s", type(exc).__name__, exc)
            parts = []
    if not "".join(parts).strip():
        found = [f"{r.api_key} ({group_label(r.group)})" for r in turn.found.results]
        parts = [("I could not finish the search in time. " + ("These APIs matched: " + "; ".join(found) + "." if found
                  else "I found no APIs that clearly match."))]
    return "".join(parts)


def _tool_events(turn: Turn, msg: ToolMessage, started: dict, keyword: Any) -> Iterator[ChatEvent]:
    t_start, name, args = started.get(msg.tool_call_id, (time.perf_counter(), msg.name or "tool", {}))
    ok, result = tool_content(msg)
    if ok:
        turn.found.tool_results.append((name, result))
    ms = round((time.perf_counter() - t_start) * 1000)
    yield turn.events.ev(ToolResultEvent, ToolResultData(call_id=msg.tool_call_id, name=name, ok=ok, result=result, ms=ms))
    if not ok or name not in RETRIEVAL_TOOLS:
        return
    turn.found.used_retrieval = True
    yield from _result_events(turn, name, args, result, keyword)


def _result_events(turn: Turn, name: str, args: dict, result: dict, keyword: Any) -> Iterator[ChatEvent]:
    """`source` events for new chunks and `result` events for new APIs of one retrieval tool result."""
    found = turn.found
    refs = R.refs_from_tool(name, result)
    for src in R.source_events(refs, found.seen_sources):
        yield turn.events.ev(SourceEvent, src)
    chunks = keyword.get_many([r["id"] for r in refs]) if keyword is not None and refs else {}
    new = R.build_results(refs, chunks, limit=max(0, R.MAX_RESULTS - len(found.seen_results)))
    if name == "suggest_missing_api":
        extra = R.suggested_result(str(args.get("feature", "")), result, new)
        if extra:
            new.append(extra)
    for res in new:
        if res.id in found.seen_results:
            continue
        found.seen_results.add(res.id)
        found.results.append(res)
        yield turn.events.ev(ResultEvent, res)


# ---- answer check and retry ----------------------------------------------------------------------------------------

def check_and_retry(turn: Turn, draft: Draft, question: str, runtime: AgentRuntime, settings: Settings,
                    search: Any = None) -> Generator[ChatEvent, None, Outcome]:
    """Build the answer, check it, retry while it fails and attempts and time are left (see docs/agent-module.md),
    then apply `answer_on_fail`. A free-text reply (no structured answer) is wrapped as-is and not checked. Retries
    run on `runtime.retry_llm` and search with `search` (`search_knowledge_base` by default); new results are sent
    as events. Returns the outcome."""
    found, out = turn.found, Outcome()
    t_check = time.perf_counter()
    enabled = bool(settings.answer_check_enabled)
    answer = draft.structured
    if answer is None:
        text = scrub(draft.text.strip(), [r.path for r in found.pool()]) or "I could not write an answer."
        out.final, out.text = wrap_text(text, found.results, settings), text
        _set_check(out, "skipped", 1, ["no_structured_answer"] if enabled else [], t_check)
        return out
    signals = found.signals()
    if not enabled:
        if _safe_finish(out, turn, answer, settings, lambda: build_answer(answer, found.pool(), settings,
                                                                          retrieval_weak=signals.strong_hits == 0)):
            _set_check(out, "skipped", 1, [], t_check)
        else:
            _set_check(out, "skipped", 1, ["build_failed"], t_check)
        return out
    llm = runtime.retry_llm
    attempts = 1
    timed_out = retry_failed = False
    result = first = _safe_check(answer, found, signals)
    while not result.ok and attempts < settings.answer_max_attempts and \
            time.perf_counter() - turn.started < settings.answer_time_budget_s - RETRY_SECONDS:
        attempts += 1
        yield turn.events.step("thinking", "recheck", "Double-checking the answer")
        phase = {"research": "retrieval", "rewrite": "generation"}.get(settings.answer_retry_strategy, result.phase)
        try:
            if phase == "retrieval":
                new = yield from _research(turn, question, llm, runtime.keyword, settings, search)
                if not new:
                    break  # nothing new found: a rewrite over the same results would not help
            retried = _regenerate(turn, question, answer, result, llm, settings)
        except RetryTimeout:
            log_event(get_logger("agent"), "WARN", "answer retry timed out", session=turn.events.session_id)
            timed_out = True
            break
        except Exception as exc:  # noqa: BLE001  a failed retry keeps the answer we have
            log_event(get_logger("agent"), "WARN", "answer retry failed", session=turn.events.session_id,
                      error=f"{type(exc).__name__}: {exc}")
            retry_failed = True
            break
        if retried is None:
            break
        answer = retried
        signals = found.signals()
        result = _safe_check(answer, found, signals)
    weak = signals.strong_hits == 0
    final = answer
    if result.ok:
        built = _safe_finish(out, turn, final, settings, lambda: build_answer(final, found.pool(), settings, retrieval_weak=weak))
        status, reasons = ("pass" if attempts == 1 else "retried"), ([] if attempts == 1 else first.reasons)
    else:
        built = _safe_finish(out, turn, final, settings, lambda: _on_fail(final, result, found.pool(), settings, weak))
        status, reasons = "partial", result.reasons + (["retry_timeout"] if timed_out else []) + \
            (["retry_failed"] if retry_failed else [])
    if built:
        _set_check(out, status, attempts, reasons, t_check)
    else:
        _set_check(out, "skipped", attempts, ["build_failed"], t_check)
    return out


def carry_results(turn: Turn, outcome: Outcome) -> Iterator[ChatEvent]:
    """A `result` event for each result the final answer's items point to that this turn has not sent (it came from
    an earlier turn: the UI clears the map for a new question, so without it the item could not be selected). The
    result joins the turn's results, so the stored answer row lists it too."""
    if outcome.final is None:
        return
    found = turn.found
    known = {r.id: r for r in found.pool()}
    for it in outcome.final.items:
        res = known.get(it.result_id or "")
        if res is None or res.id in found.seen_results:
            continue
        found.seen_results.add(res.id)
        found.results.append(res)
        yield turn.events.ev(ResultEvent, res)


def _safe_check(answer: AgentAnswer, found: Found, signals: Any) -> CheckResult:
    try:
        return check_answer(answer, found.pool(), signals)
    except Exception as exc:  # noqa: BLE001  a broken check never blocks the answer
        get_logger("agent").warning("answer check failed: %s: %s", type(exc).__name__, exc)
        return CheckResult(ok=True)


def _safe_finish(out: Outcome, turn: Turn, answer: AgentAnswer, settings: Settings, build: Any) -> bool:
    """Build the final answer; if building fails (a bug), log it and send the headline as a wrapped free-text answer
    instead of an error. Returns whether the build worked."""
    try:
        data = build()
        out.final, out.text = data, answer_to_text(data)
        return True
    except Exception as exc:  # noqa: BLE001
        log_event(get_logger("agent"), "ERROR", "building the answer failed", session=turn.events.session_id,
                  error=f"{type(exc).__name__}: {exc}")
        text = scrub(answer.headline, [r.path for r in turn.found.results]) or UNSURE
        out.final, out.text = wrap_text(text, turn.found.results, settings), text
        return False


def _set_check(out: Outcome, status: str, attempts: int, reasons: list[str], t_check: float) -> None:
    ms = round((time.perf_counter() - t_check) * 1000)
    out.check = AnswerCheck(status=status, attempts=attempts, reasons=list(reasons), ms=ms)  # type: ignore[arg-type]
    log_event(get_logger("agent"), "INFO", "answer_check", status=status, attempts=attempts,
              reasons=",".join(reasons) or "-", ms=ms)


def _on_fail(answer: AgentAnswer, result: CheckResult, results: list[ResultData], settings: Settings,
             weak: bool) -> AnswerData:
    """The answer still fails: `partial` keeps only the items that match a result (and missing-API items), drops
    file names and says what was left out; `unsure` keeps no items. Both are marked weak."""
    if getattr(settings, "answer_on_fail", "partial") == "unsure":
        kind = answer.kind if answer.kind not in ("unrelated", "clarify") else "no_answer"
        data = build_answer(AgentAnswer(kind=kind, headline=UNSURE), results, settings, retrieval_weak=weak)
        return data.model_copy(update={"confidence": "weak", "sources": []})
    answer = fold_replacements(answer, results)  # a replacement is not "not confirmed"
    paths = [r.path for r in results]

    def clean(text: str) -> str:
        return scrub(text, paths)

    keep, dropped = [], []
    for it in answer.items:
        # an item naming no API (a team, a rule) has nothing to confirm against the API results: it stays when the
        # search found strong evidence, and goes only when the retrieval itself was weak
        if it.missing or (it.api_key and match_results(it.api_key, results, allow_suggested=False)) \
                or (not it.api_key and not weak):
            keep.append(it.model_copy(update={"label": clean(it.label), "detail": clean(it.detail)}))
        else:
            dropped.append(it.api_key or it.label)
    not_covered = [clean(n) for n in answer.not_covered]
    if dropped:
        not_covered.append("Not found in the results: " + ", ".join(dropped) + ".")
    if "weak_results" in result.reasons:
        not_covered.append("The search found only weak matches for this question.")
    fixed = answer.model_copy(update={"headline": clean(answer.headline) or UNSURE, "items": keep,
                                      "warnings": [clean(w) for w in answer.warnings],
                                      "not_covered": [n for n in not_covered if n],
                                      "choices": [clean(c) for c in answer.choices]})
    return build_answer(fixed, results, settings, retrieval_weak=weak).model_copy(update={"confidence": "weak"})


def _retry_schema(api_keys: list[str]) -> type[BaseModel]:
    """AgentAnswer whose items may name only the found APIs (or none)."""
    key_type: Any = Literal[tuple(api_keys)] | None if api_keys else None  # type: ignore[valid-type]
    item = create_model("AgentItem", __base__=AgentItem,
                        api_key=(key_type, Field(default=None, description="One of the found APIs, exactly; null when "
                                                 "there is none (then set missing=true).")))
    return create_model("AgentAnswer", __base__=AgentAnswer, __doc__=AgentAnswer.__doc__,
                        items=(list[item], Field(default_factory=list, description=AgentAnswer.model_fields["items"].description)))


def _results_digest(results: list[ResultData], limit: int = 6000) -> str:
    """The found results without file names or paths: api key, title, status, team, a snippet."""
    lines = []
    for r in results:
        snippet = scrub(r.evidence[0].snippet[:200], [r.path]) if r.evidence else ""
        tag = " (suggested, not an existing API)" if r.group == "suggested" else ""
        lines.append(f"- {r.api_key}{tag} | {r.title} | status {r.status}" + (f" | team {r.team}" if r.team else "")
                     + (f" | {snippet}" if snippet else ""))
    return "\n".join(lines)[:limit]


def _uncounted(llm: Any) -> Any:
    """The model without its own callbacks, for the answer check's calls: their tokens are added to the turn's usage
    (`done.usage`), so a usage handler attached to the model (evaluation's translator) must not count them again."""
    if not getattr(llm, "callbacks", None) or not hasattr(llm, "model_copy"):
        return llm
    try:
        return llm.model_copy(update={"callbacks": None})
    except Exception:  # noqa: BLE001
        return llm


def retry_model(llm: Any, settings: Settings, timeout: float) -> Any:
    """The CRAG model at the CRAG reasoning effort, each request limited to `timeout` seconds, when it has those
    settings (a real chat model, or both models of a main + backup pair); else as it is. Never with the model's own
    callbacks (`_uncounted`)."""
    llm = _uncounted(llm)
    if isinstance(llm, FallbackChatModel):
        if llm.backup is None:
            return llm.map_models(lambda m: retry_model(m, settings, timeout))
        main_t, backup_t = split_retry_time(timeout)  # the main (no client retries) must leave time for the backup
        if llm.sticky_active():  # sticky cooldown: the backup goes first, so it gets the larger share
            main_t, backup_t = backup_t, main_t
        return llm.model_copy(update={"main": retry_model(llm.main, settings, main_t),
                                      "backup": retry_model(llm.backup, settings, backup_t)})
    if not hasattr(llm, "model_copy") or not hasattr(llm, "reasoning_effort"):
        return llm
    update: dict[str, Any] = {"reasoning_effort": settings.llm_crag_effort or None}
    if isinstance(getattr(llm, "model_kwargs", None), dict):
        update["model_kwargs"] = {**llm.model_kwargs, "timeout": timeout}  # sent with the request (OpenAI client)
    try:
        return llm.model_copy(update=update)
    except Exception:  # noqa: BLE001
        return llm


def split_retry_time(timeout: float) -> tuple[float, float]:
    """(main, backup) request timeouts within one retry deadline: the main about two thirds, the backup the rest (a
    third, at least MIN_RETRY_TIMEOUT_S / 2); each at least MIN_RETRY_TIMEOUT_S / 2 (the deadline itself still ends
    the call at `timeout`)."""
    floor = MIN_RETRY_TIMEOUT_S / 2
    main_t = max(floor, timeout - max(floor, timeout / 3))
    return main_t, max(floor, timeout - main_t)


def _retry_timeout(turn: Turn, settings: Settings) -> float:
    """Seconds left of the turn's time budget for the retry's model call, at least MIN_RETRY_TIMEOUT_S."""
    left = float(settings.answer_time_budget_s) - (time.perf_counter() - turn.started)
    return max(MIN_RETRY_TIMEOUT_S, left)


def _invoke_with_deadline(runnable: Any, msgs: Any, timeout: float) -> Any:
    """`runnable.invoke(msgs)` that gives up after `timeout` seconds (RetryTimeout). The call runs in a worker thread
    (with this context, so the active profile carries over); on timeout it is left to finish on its own (its own
    request timeout ends it) and the turn goes on without it."""
    pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="answer-retry")
    try:
        future = pool.submit(contextvars.copy_context().run, runnable.invoke, msgs)
        try:
            return future.result(timeout=timeout)
        except FutureTimeout as exc:
            raise RetryTimeout(f"no answer within {timeout:.1f} s") from exc
    finally:
        pool.shutdown(wait=False)


def _regenerate(turn: Turn, question: str, answer: AgentAnswer, result: CheckResult, llm: Any,
                settings: Settings) -> AgentAnswer | None:
    """One structured-output call over the trimmed results (`Found.retry_results`), with the exact problems of the
    last answer; its items may name only those results' APIs."""
    if llm is None:
        return None
    from core.agent.agent import load_system_prompt

    pool = turn.found.retry_results(answer, settings)
    keys = list(dict.fromkeys(r.api_key for r in pool))
    notes = "\n".join(f"- {n}" for n in result.notes) or "- The answer did not pass the check."
    msgs = [SystemMessage(content=load_system_prompt()),
            HumanMessage(content=f"Question: {question}\n\nSearch results (the only APIs you may name):\n"
                                 f"{_results_digest(pool) or '(none)'}\n\nYour previous answer had these "
                                 f"problems:\n{notes}\n\nWrite the corrected final answer.")]
    # function calling, the same mechanism the agent's ToolStrategy answer uses (verified with the chat model); the
    # json_schema default would send defaults that strict providers reject
    timeout = _retry_timeout(turn, settings)
    runnable = retry_model(llm, settings, timeout).with_structured_output(_retry_schema(keys), method="function_calling",
                                                                          include_raw=True)
    out = turn.tokens.add_crag(_invoke_with_deadline(runnable, msgs, timeout))
    if out is None:
        return None
    return _as_answer(out)


def _research(turn: Turn, question: str, llm: Any, keyword: Any, settings: Settings,
              search: Any) -> Generator[ChatEvent, None, int]:
    """Search again with 1-2 rewritten queries (keyword mode when the question names an exact endpoint and
    `crag_exact_path_keyword` is on, else hybrid; k = retrieval_k x `crag_retry_k_multiplier`). Emits `source` /
    `result` events for what is new; returns how many new results came back."""
    from core.retrieval.keyword import exact_api_filter
    from core.retrieval.modes import default_mode, enabled_modes

    queries: list[str] = []
    if llm is not None:
        try:
            out = turn.tokens.add_crag(_uncounted(llm).with_structured_output(RetryQueries, include_raw=True).invoke(
                "The search for this question about backend APIs found nothing strong. Write 1 or 2 different search "
                f"queries (synonyms; the exact METHOD /path if the question names one).\nQuestion: {question}"))
            raw = out.queries if isinstance(out, RetryQueries) else list(out.get("queries", []))
            queries = [q.strip() for q in raw if isinstance(q, str) and q.strip()][:2]
        except ModelUnavailable as exc:  # the CRAG model and its backup both failed: search with the question itself
            log_event(get_logger("agent"), "WARN", "retry queries failed", use="crag", main=exc.main, backup=exc.backup,
                      session=turn.events.session_id, error="ModelUnavailable")
        except Exception as exc:  # noqa: BLE001
            get_logger("agent").warning("retry queries failed: %s: %s", type(exc).__name__, exc)
    queries = queries or [question]
    enabled = {m.value for m in enabled_modes(settings)}
    mode = "keyword" if settings.crag_exact_path_keyword and exact_api_filter(question) else "hybrid"
    if mode not in enabled:
        mode = default_mode(settings).value
    if search is None:
        from core.tools.search_knowledge_base import search_knowledge_base as search
    found = turn.found
    before = len(found.results)
    for q in queries:
        res = search(q, mode=mode, k=settings.retrieval_k * max(1, int(settings.crag_retry_k_multiplier)), settings=settings)
        if not isinstance(res, dict) or res.get("ok") is False:
            continue
        found.tool_results.append(("search_knowledge_base", res))
        found.used_retrieval = True
        yield from _result_events(turn, "search_knowledge_base", {"query": q}, res, keyword)
    return len(found.results) - before
