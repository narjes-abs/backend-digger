"""chat(): one question in, a stream of contract events out (docs/contract.md, docs/agent-module.md).

Order of one answer: guard -> `status` retrieving -> query translation (follow-up rewrite, split) -> `status`
thinking -> agent run, mapped event by event: `status` calling_tool, `tool_call`, `tool_result`, `source`s,
`result`s -> answer check (and at most `answer_max_attempts - 1` retries of our own: `status` thinking "Double-checking
the answer", maybe more `source`s / `result`s) -> a `result` for each earlier-turn result the answer's items point to
(so the map can show and select it) -> `status` writing, `answer`, the plain text as `token` -> `done`
(usage, follow_ups, coverage, answer_check). The agent's final answer is a structured `AgentAnswer` tool call; that
call is never shown as a tool call. Every failure becomes `error` + `done`; nothing is raised out of the generator.
"""

import contextvars
import json
import threading
import time
import uuid
from collections import OrderedDict
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from dataclasses import dataclass, field
from typing import Any, Literal

from langchain_core.messages import (
    AIMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)
from langgraph.errors import GraphRecursionError
from pydantic import BaseModel, Field, create_model

from core.agent import results as R
from core.agent.agent import use_turn_settings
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
from core.agent.check import (
    CheckResult,
    check_answer,
    signals_from_tools,
)
from core.config import Settings, get_settings
from core.contracts.chat_events import (
    AnswerCheck,
    AnswerData,
    AnswerEvent,
    ChatEvent,
    Coverage,
    DoneData,
    DoneEvent,
    ErrorData,
    ErrorEvent,
    ResultData,
    ResultEvent,
    SourceEvent,
    StatusData,
    StatusEvent,
    TokenData,
    TokenEvent,
    ToolCallData,
    ToolCallEvent,
    ToolResultData,
    ToolResultEvent,
    Usage,
)
from core.guards.input_check import GuardError, validate_question
from core.llm.fallback import (
    FallbackChatModel,
    ModelUnavailable,
    new_recorder,
    use_recorder,
)
from core.logs import get_logger, log_event
from core.profiles import resolve_settings, use_profile
from core.retrieval.query_translation import rewrite_followup, split_question

CONTEXT_MARK = "\n\n--- Context for this turn (added by the system, not typed by the user) ---\n"
RECURSION_LIMIT = 16
MIN_WORDS_TO_SPLIT = 6  # shorter questions ask for one thing; skip the extra model call
MAX_SESSIONS = 200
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

_lock = threading.Lock()
_runtime: dict[str, Any] = {}
_session_results: "OrderedDict[str, dict[str, ResultData]]" = OrderedDict()


class RetryTimeout(Exception):
    """The retry's model call did not finish within the rest of the time budget."""


class RetryQueries(BaseModel):
    queries: list[str] = Field(default_factory=list, description="1 or 2 search queries for the question, worded "
                               "differently from before: synonyms, or the exact METHOD /path when the question names one.")


class FollowUps(BaseModel):
    questions: list[str] = Field(default_factory=list, description="2 or 3 short, useful next questions the user "
                                 "could ask about the backend APIs, each a complete sentence.")


# ---- default runtime (agent + chat model + stores), built on first use ------------------------------------------

def _models(settings: Settings) -> dict[str, Any]:
    """The agent (user chat model + backup), the chat model for direct calls and the CRAG model, of `settings`."""
    from core.agent.agent import build_agent, make_checkpointer
    from core.agent.model import make_use_model, make_use_pair

    main, backup = make_use_pair("chat", settings)
    return {"agent": build_agent(make_checkpointer(), model=main, backup=backup, use="chat", settings=settings,
                                 max_tool_calls=settings.agent_max_tool_calls),
            "llm": make_use_model("chat", settings), "crag": make_use_model("crag", settings)}


def _default_runtime() -> dict[str, Any]:
    with _lock:
        if not _runtime:
            from core.storage import SQLiteRecordStore
            from core.tools._common import keyword_store

            _runtime.update(**_models(get_settings()), keyword=keyword_store(None), records=SQLiteRecordStore())
        return _runtime


_profile_runtimes: dict[tuple, dict[str, Any]] = {}


def runtime_key(settings: Settings) -> tuple:
    """What a runtime is built from: the chat and CRAG models, backups and efforts, and the tool-call limit."""
    from core.llm.registry import model_for

    return (*model_for(settings, "chat"), *model_for(settings, "crag"), settings.agent_max_tool_calls)


def _runtime_for(settings: Settings) -> dict[str, Any]:
    """Agent + chat and CRAG models for a profile whose models, backups, efforts or tool-call limit differ from the
    env defaults (built once per combination); otherwise the default runtime."""
    key = runtime_key(settings)
    if key == runtime_key(get_settings()):
        return _default_runtime()
    with _lock:
        if key not in _profile_runtimes:
            from core.storage import SQLiteRecordStore
            from core.tools._common import keyword_store

            base = _runtime or {}
            _profile_runtimes[key] = {**_models(settings), "keyword": base.get("keyword") or keyword_store(None),
                                      "records": base.get("records") or SQLiteRecordStore()}
        return _profile_runtimes[key]


def reset_runtime() -> None:
    """Forget the default agent and the per-session results (tests)."""
    with _lock:
        _runtime.clear()
        _profile_runtimes.clear()
        _session_results.clear()


# ---- helpers -----------------------------------------------------------------------------------------------------

def _clean_human(text: str) -> str:
    return text.split(CONTEXT_MARK, 1)[0]


def _history(agent: Any, config: dict) -> list[dict[str, str]]:
    """Earlier turns of this thread as {role, content} (user and assistant text only, no tool traffic)."""
    try:
        messages = agent.get_state(config).values.get("messages", [])
    except Exception:  # noqa: BLE001  no memory yet is fine
        return []
    out = []
    for m in messages:
        if isinstance(m, HumanMessage):
            out.append({"role": "user", "content": _clean_human(str(m.content))})
        elif isinstance(m, AIMessage) and not m.tool_calls and str(m.content).strip():
            out.append({"role": "assistant", "content": str(m.content)})
    return out


def _remember(session_id: str, results: list[ResultData]) -> None:
    with _lock:
        bucket = _session_results.setdefault(session_id, {})
        _session_results.move_to_end(session_id)
        bucket.update({r.id: r for r in results})
        while len(_session_results) > MAX_SESSIONS:
            _session_results.popitem(last=False)


def _focus_text(session_id: str, focus_id: str) -> str:
    with _lock:
        known = dict(_session_results.get(session_id, {}))
    focus = known.get(focus_id)
    if not focus:
        return (f"Focus: the user selected result {focus_id}, which is not known here. Answer the question normally "
                "and keep all earlier results in mind.")
    others = [f"{r.api_key} ({r.group})" for r in known.values() if r.id != focus.id]
    lines = [f"Focus: the user selected result {focus.id}: {focus.api_key} (found in {focus.group}"
             + (f", team {focus.team}" if focus.team else "") + f", status {focus.status}).",
             "Focus the answer on this result, but keep all results of this conversation in mind."]
    if others:
        lines.append("Other results found so far: " + "; ".join(others[:12]) + ".")
    return " ".join(lines)


def _compose(question: str, standalone: str, searches: list[str], focus: str | None) -> str:
    extra = []
    if standalone.strip() != question.strip():
        extra.append(f"Standalone question: {standalone}")
    if len(searches) > 1:
        extra.append("Suggested searches (the question has several parts; search for each): "
                     + " | ".join(searches))
    if focus:
        extra.append(focus)
    return question + (CONTEXT_MARK + "\n".join(extra) if extra else "")


def _tool_content(msg: ToolMessage) -> tuple[bool, dict[str, Any]]:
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


MODEL_UNAVAILABLE = "The AI service isn't responding right now. Try again in a minute."


def _friendly(exc: BaseException) -> ErrorData:
    names = {c.__name__ for c in type(exc).__mro__}
    if "ModelUnavailable" in names:  # the model and its backup both failed (core/llm/fallback.py)
        return ErrorData(code="model_unavailable", message=MODEL_UNAVAILABLE, recoverable=True)
    if "ChatModelError" in names:
        return ErrorData(code="not_configured", message="The assistant is not set up yet. Ask the administrator to "
                         "configure the chat model.", recoverable=False)
    if "RateLimitError" in names:
        return ErrorData(code="rate_limited", message="The assistant is busy right now. Please try again in a moment.",
                         recoverable=True)
    if names & {"APITimeoutError", "APIConnectionError", "ConnectError", "ReadTimeout", "TimeoutException"}:
        return ErrorData(code="model_unavailable", message=MODEL_UNAVAILABLE, recoverable=True)
    if names & {"AuthenticationError", "PermissionDeniedError"}:
        return ErrorData(code="model_auth", message="The assistant's access to the language model was refused. "
                         "Ask the administrator to check its settings.", recoverable=False)
    if "ProfileNotFound" in names:
        return ErrorData(code="profile_not_found", message="That profile does not exist. Pick another one.", recoverable=True)
    if "GraphRecursionError" in names:
        return ErrorData(code="too_many_steps", message="That question needed too many steps. Please ask it more "
                         "simply or split it.", recoverable=True)
    if names & {"APIStatusError", "APIError"}:
        return ErrorData(code="model_error", message="The language model returned an error. Please try again.",
                         recoverable=True)
    return ErrorData(code="internal_error", message="Something went wrong while answering. Please try again.",
                     recoverable=True)


def _heuristic_follow_ups(results: list[ResultData]) -> list[str]:
    if results:
        first = results[0].api_key
        out = [f"Who owns {first}?", f"Is {first} deprecated?", "Which of these APIs are used on mobile?"]
    else:
        out = ["Which APIs are documented in the knowledge base?", "Which team owns a given API?"]
    return out


def make_follow_ups(llm: Any, question: str, answer: str, results: list[ResultData]) -> list[str]:
    """2-3 next questions: from the model when it can (structured output), else built from the results."""
    items: list[str] = []
    if llm is not None and answer.strip():
        try:
            apis = ", ".join(r.api_key for r in results[:6]) or "none"
            out = llm.with_structured_output(FollowUps).invoke(
                f"A developer asked about backend APIs: {question}\nAnswer given: {answer[:800]}\nAPIs found: {apis}\n"
                "Write 2 or 3 short follow-up questions the developer could ask next. Each must be answerable from "
                "API documentation (which APIs, owners, deprecation, errors, missing APIs).")
            raw = out.questions if isinstance(out, FollowUps) else list(out.get("questions", []))
            items = [q.strip() for q in raw if isinstance(q, str) and q.strip()]
        except Exception as exc:  # noqa: BLE001
            get_logger("agent").warning("follow_ups failed: %s: %s", type(exc).__name__, exc)
    items = list(dict.fromkeys(q[:140] for q in items))[:3]
    for q in _heuristic_follow_ups(results):
        if len(items) >= 3:
            break
        if q not in items:
            items.append(q)
    return items[:3]


def _coverage(records: Any) -> list[Coverage]:
    """Indexed sources and when they were indexed (documents table of the record store)."""
    if records is None:
        return []
    try:
        docs = records.query("documents", {"status": "indexed"}, order_by="source")
    except Exception:  # noqa: BLE001
        return []
    return [Coverage(source=str(d["source"]), indexed_at=str(d["indexed_at"])) for d in docs if d.get("indexed_at")]


@dataclass
class _Turn:
    session_id: str
    seq: int = 0
    tools: list[str] = field(default_factory=list)
    results: list[ResultData] = field(default_factory=list)
    answer: list[str] = field(default_factory=list)  # free text the model wrote (used only without a structured answer)
    in_tokens: int = 0
    out_tokens: int = 0
    crag_in: int = 0  # part of in_tokens / out_tokens spent by the CRAG model (answer-check retry)
    crag_out: int = 0
    used_retrieval: bool = False
    follow_ups: list[str] | None = None
    records: Any = None
    tool_results: list[tuple[str, dict]] = field(default_factory=list)
    t0: float = field(default_factory=time.perf_counter)
    question: str = ""
    structured: AgentAnswer | None = None
    final: AnswerData | None = None
    text: str = ""
    check: AnswerCheck | None = None
    seen_sources: set[str] = field(default_factory=set)
    seen_results: set[str] = field(default_factory=set)
    drop_weak: bool = True  # crag_drop_weak: weak hits stay out of the fallback answer's prompt too
    steps: list[str] = field(default_factory=list)  # step ids sent as `status` events (one `turn` log line lists them)

    def step(self, stage: str, step: str, label: str) -> Any:
        """A `status` event for one step of the turn; a step already announced is not repeated back to back."""
        if not self.steps or self.steps[-1] != step:
            self.steps.append(step)
        return self.ev(StatusEvent, StatusData(stage=stage, step=step, label=label))

    def ev(self, cls: type, data: Any) -> Any:
        event = cls(session_id=self.session_id, seq=self.seq, data=data)
        self.seq += 1
        return event


# ---- the stream ----------------------------------------------------------------------------------------------------

def chat(
    session_id: str,
    message: str,
    focus_id: str | None = None,
    *,
    agent: Any = None,
    llm: Any = None,
    keyword: Any = None,
    records: Any = None,
    settings: Settings | None = None,
    profile_id: str | None = None,
    search: Any = None,
    crag_llm: Any = None,
) -> Iterator[ChatEvent]:
    """Answer `message` in the conversation `session_id` (= thread id). `agent`, `llm` (the chat model's direct calls),
    `crag_llm` (the answer check's retry; default: the CRAG model of the runtime, or `llm` when `llm` is given),
    `keyword` (chunk lookup), `records` (coverage) and `search` (the answer check's extra search,
    `search_knowledge_base` by default) default to the real ones, built on first use; tests pass fakes. The settings
    come from the profile `profile_id` (default: the active one) unless `settings` is given."""
    turn = _Turn(session_id)
    t0 = turn.t0
    status = "ok"
    message_id = uuid.uuid4().hex
    recorder = new_recorder()
    resolved: Settings | None = None
    try:
        resolved = settings or resolve_settings(profile_id)
        inner = _run(turn, message, focus_id, agent, llm, keyword, records, resolved, use_default_agent=settings is None,
                     search=search, crag_llm=crag_llm)
        while True:  # the profile is set only while the generator runs, so the agent's tools search with it
            with use_profile(profile_id), use_turn_settings(resolved), use_recorder(recorder):
                try:
                    event = next(inner)
                except StopIteration:
                    break
            yield event
    except GuardError as exc:
        status = f"blocked:{exc.code}"
        yield turn.ev(ErrorEvent, ErrorData(code=exc.code, message=exc.message, recoverable=True))
    except Exception as exc:  # noqa: BLE001  the stream must always end with `done`
        status = f"error:{type(exc).__name__}"
        log_event(get_logger("agent"), "ERROR", "turn failed", session=session_id, error=f"{type(exc).__name__}: {exc}")
        yield turn.ev(ErrorEvent, _friendly(exc))
    ms = round((time.perf_counter() - t0) * 1000)
    model = recorder["agent"] or (resolved.chat_model if resolved is not None else None)
    crag = {}
    if turn.crag_in or turn.crag_out:
        crag_model = next((m for u, m in reversed(recorder["calls"]) if u == "crag"), None) or \
            (resolved.llm_crag_model if resolved is not None else None)
        crag = {"crag_model": crag_model or "-", "crag_input_tokens": turn.crag_in, "crag_output_tokens": turn.crag_out}
    log_event(get_logger("agent"), "INFO" if status == "ok" else "WARN", "turn", session=session_id,
              tools=",".join(turn.tools) or "-", ms=ms, input_tokens=turn.in_tokens, output_tokens=turn.out_tokens,
              results=len(turn.results), status=status, model=model or "-", steps=",".join(turn.steps) or "-", **crag)
    if status == "ok" and turn.final is not None:
        _save_answer(turn, message_id)
    yield turn.ev(DoneEvent, DoneData(
        message_id=message_id,
        usage=Usage(input_tokens=turn.in_tokens, output_tokens=turn.out_tokens),
        follow_ups=turn.follow_ups,
        coverage=_coverage(turn.records) if turn.used_retrieval and status == "ok" else None,
        answer_check=turn.check if status == "ok" else None,
        model=recorder["agent"],  # only a model that answered; omitted (None) when none did
    ))


def _save_answer(turn: _Turn, message_id: str) -> None:
    """The turn's answer row in the feedback store (what a later thumbs up / down refers to); never fails the turn."""
    try:
        from core.storage.feedback_store import FeedbackStore

        FeedbackStore().save_answer(message_id, turn.session_id, turn.question,
                                    turn.final.model_dump(mode="json") if turn.final else None, turn.text,
                                    [r.id for r in turn.results], turn.check.model_dump() if turn.check else None)
    except Exception as exc:  # noqa: BLE001
        get_logger("agent").warning("saving the answer failed: %s: %s", type(exc).__name__, exc)


def _run(turn: _Turn, message: str, focus_id: str | None, agent: Any, llm: Any, keyword: Any, records: Any,
         settings: Settings, use_default_agent: bool = False, search: Any = None,
         crag_llm: Any = None) -> Iterator[ChatEvent]:
    question = validate_question(message, settings)
    turn.question = question
    if agent is None:  # jev: the picker chooses the chat and CRAG models for this question
        from core.llm.jev import resolve_uses

        settings = resolve_uses(settings, ("chat", "crag"), question)
    turn.drop_weak = bool(settings.crag_drop_weak)
    if agent is None:
        rt = _runtime_for(settings) if use_default_agent else _default_runtime()
        crag_llm = crag_llm or (llm if llm is not None else rt.get("crag"))
        agent, llm, keyword, records = rt["agent"], llm or rt["llm"], keyword or rt["keyword"], records or rt["records"]
    crag_llm = crag_llm or llm
    turn.records = records
    config = {"configurable": {"thread_id": turn.session_id}, "recursion_limit": RECURSION_LIMIT}

    yield turn.step("retrieving", "understand", "Understanding your question")
    standalone, searches = question, [question]
    if llm is not None:
        history = _history(agent, config)
        if history:  # a follow-up: the rewrite is a model call
            yield turn.step("retrieving", "rephrase", "Rephrasing your question")
        standalone = rewrite_followup(history, question, llm)
        if len(standalone.split()) >= MIN_WORDS_TO_SPLIT:
            searches = split_question(standalone, llm)
        else:
            searches = [standalone]
    focus = _focus_text(turn.session_id, focus_id) if focus_id else None
    content = _compose(question, standalone, searches, focus)

    yield turn.step("thinking", "search", "Searching the knowledge base")
    started: dict[str, tuple[float, str, dict]] = {}
    try:
        # "messages" keeps the model streaming (the main's stall timeout is per chunk, not per answer); the free text
        # is taken from each finished model message in "updates", so a main that failed mid-stream (the backup then
        # answered) leaves no partial text behind
        for mode, data in agent.stream({"messages": [HumanMessage(content=content)]}, config,
                                       stream_mode=["messages", "updates"]):
            if mode == "messages":
                continue
            for node, update in (data or {}).items():
                if not isinstance(update, dict):
                    continue
                if node == "model" and update.get("structured_response") is not None:
                    turn.structured = _as_answer(update["structured_response"])
                for msg in update.get("messages", []):
                    if node == "model" and isinstance(msg, AIMessage):
                        if str(msg.text):  # kept for the free-text fallback; the answer is sent after the check
                            turn.answer.append(str(msg.text))
                        usage = msg.usage_metadata or {}
                        turn.in_tokens += int(usage.get("input_tokens", 0))
                        turn.out_tokens += int(usage.get("output_tokens", 0))
                        for call in msg.tool_calls:
                            if call["name"] == SCHEMA_TOOL:
                                continue
                            started[call["id"]] = (time.perf_counter(), call["name"], call["args"])
                            turn.tools.append(call["name"])
                            yield turn.step("calling_tool", TOOL_STEPS.get(call["name"], "search"),
                                            TOOL_LABELS.get(call["name"], f"Calling {call['name']}"))
                            yield turn.ev(ToolCallEvent, ToolCallData(call_id=call["id"], name=call["name"], args=call["args"]))
                    elif node == "tools" and isinstance(msg, ToolMessage):
                        yield from _tool_events(turn, msg, started, keyword)
                if node == "tools":  # the model now reads what the tools found
                    yield turn.step("thinking", "compare", "Comparing the results")
    except GraphRecursionError:
        if not turn.tool_results:
            raise
        log_event(get_logger("agent"), "WARN", "step limit reached, answering from collected results", session=turn.session_id)
        turn.structured = None
        _fallback_answer(turn, question, llm)
    else:
        if turn.structured is None and not "".join(turn.answer).strip() and turn.tool_results:
            log_event(get_logger("agent"), "WARN", "no answer after the tool round, answering from collected results",
                      session=turn.session_id)
            _fallback_answer(turn, question, llm)

    if turn.structured is not None and settings.answer_check_enabled:
        yield turn.step("thinking", "check", "Checking the answer")
    yield from _check_and_retry(turn, standalone, crag_llm, keyword, settings, search)
    yield from _carry_results(turn)
    yield turn.step("writing", "write", "Writing the answer")
    yield turn.ev(AnswerEvent, turn.final)
    if turn.text:
        yield turn.ev(TokenEvent, TokenData(text=turn.text))
    _remember(turn.session_id, turn.results)
    _remember_answer(agent, config, turn.text)
    turn.follow_ups = make_follow_ups(llm, standalone, turn.text, turn.results) if turn.text.strip() else None


def _as_answer(raw: Any) -> AgentAnswer | None:
    try:
        return raw if isinstance(raw, AgentAnswer) else AgentAnswer.model_validate(
            raw.model_dump() if isinstance(raw, BaseModel) else raw)
    except Exception:  # noqa: BLE001  a malformed answer falls back to the free text
        return None


def _remember_answer(agent: Any, config: dict, text: str) -> None:
    """Write the final plain text into the checkpoint thread as an assistant message. After a structured answer the
    thread holds only the schema tool call, so without this the next turn's follow-up rewrite would not see it."""
    if not text.strip():
        return
    try:
        messages = agent.get_state(config).values.get("messages", [])
        last = messages[-1] if messages else None
        if isinstance(last, AIMessage) and not last.tool_calls and str(last.content).strip() == text.strip():
            return  # the free-text reply is in the thread already
        agent.update_state(config, {"messages": [AIMessage(content=text)]})
    except Exception as exc:  # noqa: BLE001
        get_logger("agent").warning("saving the answer to memory failed: %s: %s", type(exc).__name__, exc)


# ---- answer check and retry ----------------------------------------------------------------------------------------

def _check_and_retry(turn: _Turn, question: str, llm: Any, keyword: Any, settings: Settings,
                     search: Any) -> Iterator[ChatEvent]:
    """Fill `turn.final`, `turn.text` and `turn.check`: build the answer, check it, retry while it fails and attempts
    and time are left (see docs/agent-module.md), then apply `answer_on_fail`. A free-text reply (no structured
    answer) is wrapped as-is and not checked."""
    t_check = time.perf_counter()
    enabled = bool(settings.answer_check_enabled)
    answer = turn.structured
    if answer is None:
        text = scrub("".join(turn.answer).strip(), [r.path for r in _pool(turn)]) or "I could not write an answer."
        turn.final, turn.text = wrap_text(text, turn.results, settings), text
        _set_check(turn, "skipped", 1, ["no_structured_answer"] if enabled else [], t_check)
        return
    signals = _signals(turn)
    if not enabled:
        if _safe_finish(turn, answer, settings, lambda: build_answer(answer, _pool(turn), settings,
                                                                     retrieval_weak=signals.strong_hits == 0)):
            _set_check(turn, "skipped", 1, [], t_check)
        else:
            _set_check(turn, "skipped", 1, ["build_failed"], t_check)
        return
    attempts = 1
    timed_out = retry_failed = False
    result = first = _safe_check(answer, turn, signals)
    while not result.ok and attempts < settings.answer_max_attempts and \
            time.perf_counter() - turn.t0 < settings.answer_time_budget_s - RETRY_SECONDS:
        attempts += 1
        yield turn.step("thinking", "recheck", "Double-checking the answer")
        phase = {"research": "retrieval", "rewrite": "generation"}.get(settings.answer_retry_strategy, result.phase)
        try:
            if phase == "retrieval":
                new = yield from _research(turn, question, llm, keyword, settings, search)
                if not new:
                    break  # nothing new found: a rewrite over the same results would not help
            retried = _regenerate(turn, question, answer, result, llm, settings)
        except RetryTimeout:
            log_event(get_logger("agent"), "WARN", "answer retry timed out", session=turn.session_id)
            timed_out = True
            break
        except Exception as exc:  # noqa: BLE001  a failed retry keeps the answer we have
            log_event(get_logger("agent"), "WARN", "answer retry failed", session=turn.session_id,
                      error=f"{type(exc).__name__}: {exc}")
            retry_failed = True
            break
        if retried is None:
            break
        answer = retried
        signals = _signals(turn)
        result = _safe_check(answer, turn, signals)
    weak = signals.strong_hits == 0
    final = answer
    if result.ok:
        built = _safe_finish(turn, final, settings, lambda: build_answer(final, _pool(turn), settings, retrieval_weak=weak))
        status, reasons = ("pass" if attempts == 1 else "retried"), ([] if attempts == 1 else first.reasons)
    else:
        built = _safe_finish(turn, final, settings, lambda: _on_fail(final, result, _pool(turn), settings, weak))
        status, reasons = "partial", result.reasons + (["retry_timeout"] if timed_out else []) + \
            (["retry_failed"] if retry_failed else [])
    if built:
        _set_check(turn, status, attempts, reasons, t_check)
    else:
        _set_check(turn, "skipped", attempts, ["build_failed"], t_check)


def _carry_results(turn: _Turn) -> Iterator[ChatEvent]:
    """A `result` event for each result the final answer's items point to that this turn has not sent (it came from
    an earlier turn: the UI clears the map for a new question, so without it the item could not be selected). The
    result joins `turn.results`, so the stored answer row lists it too."""
    if turn.final is None:
        return
    known = {r.id: r for r in _pool(turn)}
    for it in turn.final.items:
        res = known.get(it.result_id or "")
        if res is None or res.id in turn.seen_results:
            continue
        turn.seen_results.add(res.id)
        turn.results.append(res)
        yield turn.ev(ResultEvent, res)


def _pool(turn: _Turn) -> list[ResultData]:
    """Results an answer may point to: this turn's, then the earlier ones of the conversation (a follow-up such as
    "what does it return?" is answered from them without a new search)."""
    with _lock:
        earlier = list(_session_results.get(turn.session_id, {}).values())
    ids = {r.id for r in turn.results}
    return turn.results + [r for r in earlier if r.id not in ids]


def _signals(turn: _Turn) -> Any:
    """Retrieval signals of this turn; a turn that did not search at all counts the conversation's earlier results."""
    signals = signals_from_tools(turn.tool_results)
    if not signals.searched:
        signals.strong_hits = len(_pool(turn))
    return signals


def _safe_check(answer: AgentAnswer, turn: _Turn, signals: Any) -> CheckResult:
    try:
        return check_answer(answer, _pool(turn), signals)
    except Exception as exc:  # noqa: BLE001  a broken check never blocks the answer
        get_logger("agent").warning("answer check failed: %s: %s", type(exc).__name__, exc)
        return CheckResult(ok=True)


def _finish(turn: _Turn, data: AnswerData) -> None:
    turn.final, turn.text = data, answer_to_text(data)


def _safe_finish(turn: _Turn, answer: AgentAnswer, settings: Settings, build: Any) -> bool:
    """Build the final answer; if building fails (a bug), log it and send the headline as a wrapped free-text answer
    instead of an error. Returns whether the build worked."""
    try:
        _finish(turn, build())
        return True
    except Exception as exc:  # noqa: BLE001
        log_event(get_logger("agent"), "ERROR", "building the answer failed", session=turn.session_id,
                  error=f"{type(exc).__name__}: {exc}")
        text = scrub(answer.headline, [r.path for r in turn.results]) or UNSURE
        turn.final, turn.text = wrap_text(text, turn.results, settings), text
        return False


def _set_check(turn: _Turn, status: str, attempts: int, reasons: list[str], t_check: float) -> None:
    ms = round((time.perf_counter() - t_check) * 1000)
    turn.check = AnswerCheck(status=status, attempts=attempts, reasons=list(reasons), ms=ms)  # type: ignore[arg-type]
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
        if it.missing or (it.api_key and match_results(it.api_key, results, allow_suggested=False)):
            keep.append(it.model_copy(update={"label": clean(it.label), "detail": clean(it.detail)}))
        else:
            dropped.append(it.api_key or it.label)
    not_covered = [clean(n) for n in answer.not_covered]
    if dropped:
        not_covered.append("Not confirmed by your sources: " + ", ".join(dropped) + ".")
    if "weak_results" in result.reasons:
        not_covered.append("The sources found do not clearly answer this.")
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


def _add_usage(turn: _Turn, out: Any) -> Any:
    """Add the tokens of one structured-output call of the answer check's retry (CRAG model) made with
    `include_raw=True` to the turn and return the parsed object. Stand-ins that ignore `include_raw` return the parsed
    object itself (no tokens)."""
    if isinstance(out, dict) and "raw" in out and "parsed" in out:
        usage = getattr(out["raw"], "usage_metadata", None) or {}
        tin, tout = int(usage.get("input_tokens", 0)), int(usage.get("output_tokens", 0))
        turn.in_tokens += tin
        turn.out_tokens += tout
        turn.crag_in += tin
        turn.crag_out += tout
        if out["parsed"] is None and out.get("parsing_error") is not None:
            raise out["parsing_error"]  # as without include_raw: the caller logs it and keeps what it has
        return out["parsed"]
    return out


def _retry_model(llm: Any, settings: Settings, timeout: float) -> Any:
    """The CRAG model at the CRAG reasoning effort, each request limited to `timeout` seconds, when it has those
    settings (a real chat model, or both models of a main + backup pair); else as it is. Never with the model's own
    callbacks (`_uncounted`)."""
    llm = _uncounted(llm)
    if isinstance(llm, FallbackChatModel):
        if llm.backup is None:
            return llm.map_models(lambda m: _retry_model(m, settings, timeout))
        main_t, backup_t = split_retry_time(timeout)  # the main (no client retries) must leave time for the backup
        if llm.sticky_active():  # sticky cooldown: the backup goes first, so it gets the larger share
            main_t, backup_t = backup_t, main_t
        return llm.model_copy(update={"main": _retry_model(llm.main, settings, main_t),
                                      "backup": _retry_model(llm.backup, settings, backup_t)})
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


def _retry_timeout(turn: _Turn, settings: Settings) -> float:
    """Seconds left of the turn's time budget for the retry's model call, at least MIN_RETRY_TIMEOUT_S."""
    left = float(settings.answer_time_budget_s) - (time.perf_counter() - turn.t0)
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


def _retry_results(turn: _Turn, answer: AgentAnswer, settings: Settings) -> list[ResultData]:
    """The results a generation retry works from: this turn's strong results (score >= min_similarity) plus the
    results the answer's items matched (also from earlier turns); weak and unrelated earlier ones are dropped. Falls
    back to all known results when that leaves nothing."""
    pool = _pool(turn)
    matched = {r.id for it in answer.items if it.api_key for r in match_results(it.api_key, pool)}
    turn_ids = {r.id for r in turn.results}
    floor = float(getattr(settings, "min_similarity", 0.0) or 0.0)
    kept = [r for r in pool if r.id in matched or (r.id in turn_ids and r.score >= floor)]
    return kept or pool


def _regenerate(turn: _Turn, question: str, answer: AgentAnswer, result: CheckResult, llm: Any,
                settings: Settings) -> AgentAnswer | None:
    """One structured-output call over the trimmed results (`_retry_results`), with the exact problems of the last
    answer; its items may name only those results' APIs."""
    if llm is None:
        return None
    from core.agent.agent import load_system_prompt

    pool = _retry_results(turn, answer, settings)
    keys = list(dict.fromkeys(r.api_key for r in pool))
    notes = "\n".join(f"- {n}" for n in result.notes) or "- The answer did not pass the check."
    msgs = [SystemMessage(content=load_system_prompt()),
            HumanMessage(content=f"Question: {question}\n\nSearch results (the only APIs you may name):\n"
                                 f"{_results_digest(pool) or '(none)'}\n\nYour previous answer had these "
                                 f"problems:\n{notes}\n\nWrite the corrected final answer.")]
    # function calling, the same mechanism the agent's ToolStrategy answer uses (verified with the chat model); the
    # json_schema default would send defaults that strict providers reject
    timeout = _retry_timeout(turn, settings)
    runnable = _retry_model(llm, settings, timeout).with_structured_output(_retry_schema(keys), method="function_calling",
                                                                            include_raw=True)
    out = _add_usage(turn, _invoke_with_deadline(runnable, msgs, timeout))
    if out is None:
        return None
    return _as_answer(out)


def _research(turn: _Turn, question: str, llm: Any, keyword: Any, settings: Settings,
              search: Any) -> Iterator[ChatEvent]:
    """Search again with 1-2 rewritten queries (keyword mode when the question names an exact endpoint and
    `crag_exact_path_keyword` is on, else hybrid; k = retrieval_k x `crag_retry_k_multiplier`). Emits `source` /
    `result` events for what is new; returns how many new results came back."""
    from core.retrieval.keyword import exact_api_filter
    from core.retrieval.modes import default_mode, enabled_modes

    queries: list[str] = []
    if llm is not None:
        try:
            out = _add_usage(turn, _uncounted(llm).with_structured_output(RetryQueries, include_raw=True).invoke(
                "The search for this question about backend APIs found nothing strong. Write 1 or 2 different search "
                f"queries (synonyms; the exact METHOD /path if the question names one).\nQuestion: {question}"))
            raw = out.queries if isinstance(out, RetryQueries) else list(out.get("queries", []))
            queries = [q.strip() for q in raw if isinstance(q, str) and q.strip()][:2]
        except ModelUnavailable as exc:  # the CRAG model and its backup both failed: search with the question itself
            log_event(get_logger("agent"), "WARN", "retry queries failed", use="crag", main=exc.main, backup=exc.backup,
                      session=turn.session_id, error="ModelUnavailable")
        except Exception as exc:  # noqa: BLE001
            get_logger("agent").warning("retry queries failed: %s: %s", type(exc).__name__, exc)
    queries = queries or [question]
    enabled = {m.value for m in enabled_modes(settings)}
    mode = "keyword" if settings.crag_exact_path_keyword and exact_api_filter(question) else "hybrid"
    if mode not in enabled:
        mode = default_mode(settings).value
    if search is None:
        from core.tools.search_knowledge_base import search_knowledge_base as search
    before = len(turn.results)
    for q in queries:
        res = search(q, mode=mode, k=settings.retrieval_k * max(1, int(settings.crag_retry_k_multiplier)), settings=settings)
        if not isinstance(res, dict) or res.get("ok") is False:
            continue
        turn.tool_results.append(("search_knowledge_base", res))
        turn.used_retrieval = True
        yield from _result_events(turn, "search_knowledge_base", {"query": q}, res, keyword)
    return len(turn.results) - before


# ---- fallback and tool events --------------------------------------------------------------------------------------

def _digest(turn: _Turn, limit: int = 6000) -> str:
    lines = []
    for name, res in turn.tool_results:
        items = res.get("results") or res.get("near_apis") or [e for t in res.get("teams", []) for e in t.get("evidence", [])]
        for it in [i for i in items if not (turn.drop_weak and i.get("weak"))][:8]:
            lines.append(f"[{name}] {it.get('api_key') or '-'} | weak={it.get('weak')} | {str(it.get('snippet', ''))[:200]}")
    return "\n".join(lines)[:limit]


def _fallback_answer(turn: _Turn, question: str, llm: Any) -> None:
    """The step limit was hit: answer from the tool results already collected (a model call without tools; if that
    fails, a plain list of what was found), never just an error. The text is sent after the check, like any answer."""
    digest = _digest(turn)
    turn.answer = []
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
                    turn.answer.append(text)
                usage = getattr(chunk, "usage_metadata", None) or {}
                turn.in_tokens += int(usage.get("input_tokens", 0))
                turn.out_tokens += int(usage.get("output_tokens", 0))
        except Exception as exc:  # noqa: BLE001
            get_logger("agent").warning("fallback answer failed: %s: %s", type(exc).__name__, exc)
            turn.answer = []
    if not "".join(turn.answer).strip():
        found = [f"{r.api_key} ({group_label(r.group)})" for r in turn.results]
        turn.answer = [("I could not finish the search in time. " + ("These APIs matched: " + "; ".join(found) + "." if found
                        else "I found no APIs that clearly match."))]


def _tool_events(turn: _Turn, msg: ToolMessage, started: dict, keyword: Any) -> Iterator[ChatEvent]:
    t_start, name, args = started.get(msg.tool_call_id, (time.perf_counter(), msg.name or "tool", {}))
    ok, result = _tool_content(msg)
    if ok:
        turn.tool_results.append((name, result))
    ms = round((time.perf_counter() - t_start) * 1000)
    yield turn.ev(ToolResultEvent, ToolResultData(call_id=msg.tool_call_id, name=name, ok=ok, result=result, ms=ms))
    if not ok or name not in RETRIEVAL_TOOLS:
        return
    turn.used_retrieval = True
    yield from _result_events(turn, name, args, result, keyword)


def _result_events(turn: _Turn, name: str, args: dict, result: dict, keyword: Any) -> Iterator[ChatEvent]:
    """`source` events for new chunks and `result` events for new APIs of one retrieval tool result."""
    refs = R.refs_from_tool(name, result)
    for src in R.source_events(refs, turn.seen_sources):
        yield turn.ev(SourceEvent, src)
    chunks = keyword.get_many([r["id"] for r in refs]) if keyword is not None and refs else {}
    found = R.build_results(refs, chunks, limit=max(0, R.MAX_RESULTS - len(turn.seen_results)))
    if name == "suggest_missing_api":
        extra = R.suggested_result(str(args.get("feature", "")), result, found)
        if extra:
            found.append(extra)
    for res in found:
        if res.id in turn.seen_results:
            continue
        turn.seen_results.add(res.id)
        turn.results.append(res)
        yield turn.ev(ResultEvent, res)
