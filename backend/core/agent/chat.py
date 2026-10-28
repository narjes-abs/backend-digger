"""chat(): one question in, a stream of contract events out (docs/contract.md, docs/agent-module.md).

Order of one answer: guard -> `status` retrieving -> query translation (follow-up rewrite, split) -> `status`
thinking -> agent run, mapped event by event: `status` calling_tool, `tool_call`, `tool_result`, `source`s,
`result`s -> answer check (and at most `answer_max_attempts - 1` retries of our own: `status` thinking "Double-checking
the answer", maybe more `source`s / `result`s) -> a `result` for each earlier-turn result the answer's items point to
(so the map can show and select it) -> `status` writing, `answer`, the plain text as `token` -> `done`
(usage, follow_ups, coverage, answer_check). The agent's final answer is a structured `AgentAnswer` tool call; that
call is never shown as a tool call. Every failure becomes `error` + `done`; nothing is raised out of the generator.
The agent run, the check and its retries are the answer turn (core/agent/turn.py); this module orchestrates it.
"""

import contextvars
import dataclasses
import threading
import time
import uuid
from collections.abc import Generator, Iterator
from concurrent.futures import wait
from dataclasses import dataclass
from typing import Any

from langchain_core.messages import AIMessage, HumanMessage
from pydantic import BaseModel, Field

from core.agent import memory
from core.agent.agent import use_turn_settings
from core.agent.runtime import AgentRuntime, default_runtime, runtime_for
from core.agent.turn import (
    Emitter,
    Outcome,
    Turn,
    carry_results,
    check_and_retry,
    stream_answer,
)
from core.config import Settings
from core.contracts.chat_events import (
    AnswerEvent,
    ChatEvent,
    Coverage,
    DoneData,
    DoneEvent,
    ErrorData,
    ErrorEvent,
    ModelUsage,
    ResultData,
    TokenData,
    TokenEvent,
    Usage,
)
from core.guards.input_check import GuardError, validate_question
from core.llm.policy import new_recorder, tokens_of, use_recorder
from core.logs import get_logger, log_event
from core.profiles import resolve_settings, use_profile
from core.retrieval.query_translation import rewrite_followup, split_question

CONTEXT_MARK = "\n\n--- Context for this turn (added by the system, not typed by the user) ---\n"
RECURSION_LIMIT = 16
MIN_WORDS_TO_SPLIT = 6  # shorter questions ask for one thing; skip the extra model call


class FollowUps(BaseModel):
    questions: list[str] = Field(default_factory=list, description="2 or 3 short, useful next questions the user "
                                 "could ask about the backend APIs, each a complete sentence.")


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


def _focus_text(known: dict[str, ResultData], focus_id: str) -> str:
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
class _Reply:
    """What a finished turn hands back to `chat()` for the `done` event and the stored answer row."""

    question: str
    outcome: Outcome
    follow_ups: list[str] | None
    records: Any


# ---- the stream ----------------------------------------------------------------------------------------------------

def chat(
    session_id: str,
    message: str,
    focus_id: str | None = None,
    *,
    runtime: AgentRuntime | None = None,
    keyword: Any = None,
    records: Any = None,
    settings: Settings | None = None,
    profile_id: str | None = None,
    search: Any = None,
) -> Iterator[ChatEvent]:
    """Answer `message` in the conversation `session_id` (= thread id). `runtime` (agent, models, stores) defaults to
    the chat runtime of the settings, built on first use (jev picks its models per question); evaluation passes its
    own and tests pass fakes. `keyword` (chunk lookup) and `records` (coverage) replace the runtime's stores, and
    `search` is the answer check's extra search (`search_knowledge_base` by default). The settings come from the
    profile `profile_id` (default: the active one) unless `settings` is given."""
    turn = Turn(Emitter(session_id))
    status = "cancelled"  # until the stream ends on its own (a client that leaves closes it at a `yield`)
    message_id = uuid.uuid4().hex
    recorder = new_recorder()
    resolved: Settings | None = None
    reply: _Reply | None = None
    ms: int | None = None
    try:
        try:
            resolved = settings or resolve_settings(profile_id)
            inner = _run(turn, message, focus_id, runtime, keyword, records, resolved,
                         use_default_agent=settings is None, search=search)
            while True:  # the profile is set only while the generator runs, so the agent's tools search with it
                with use_profile(profile_id), use_turn_settings(resolved), use_recorder(recorder):
                    try:
                        event = next(inner)
                    except StopIteration as stop:
                        reply = stop.value
                        break
                yield event
            status = "ok"
        except GuardError as exc:
            status = f"blocked:{exc.code}"
            yield turn.events.ev(ErrorEvent, ErrorData(code=exc.code, message=exc.message, recoverable=True))
        except Exception as exc:  # noqa: BLE001  the stream must always end with `done`
            status = f"error:{type(exc).__name__}"
            log_event(get_logger("agent"), "ERROR", "turn failed", session=session_id,
                      error=f"{type(exc).__name__}: {exc}")
            yield turn.events.ev(ErrorEvent, _friendly(exc))
        found = turn.found
        ms = round((time.perf_counter() - turn.started) * 1000)
        ok = status == "ok" and reply is not None
        if ok and reply.outcome.final is not None:
            _save_answer(session_id, message_id, reply, found.results)
        yield turn.events.ev(DoneEvent, DoneData(
            message_id=message_id,
            usage=_usage(tokens_of(recorder)),
            follow_ups=reply.follow_ups if ok else None,
            coverage=_coverage(reply.records) if ok and found.used_retrieval else None,
            answer_check=reply.outcome.check if ok else None,
            model=recorder["agent"],  # only a model that answered; omitted (None) when none did
        ))
    finally:  # also when the client left mid-stream: every turn writes its `turn` line, once
        _log_turn(turn, recorder, status, resolved, ms)


def _usage(tokens: list[tuple[str, str, int, int]]) -> Usage:
    return Usage(input_tokens=sum(t[2] for t in tokens), output_tokens=sum(t[3] for t in tokens),
                 by_model=[ModelUsage(use=u, model=m or None, input_tokens=i, output_tokens=o) for u, m, i, o in tokens])


def _log_turn(turn: Turn, recorder: dict, status: str, resolved: Settings | None, ms: int | None) -> None:
    """The agent's `turn` line (read by the Usage analytics, core/analytics/usage.py): `input_tokens` / `output_tokens`
    are every paid call of the turn, `by_model` splits them as `use|model|in|out` entries (priced each at its own
    model), `model` is the agent model that answered, `crag_*` the answer check's retry. A retry that missed its
    deadline still runs and is paid, though `done` went without it: the line is then written from a background thread
    once it ends (bounded by its timeout), so the stream closes at once and its tokens are still counted."""
    ms = ms if ms is not None else round((time.perf_counter() - turn.started) * 1000)
    if not turn.abandoned:
        _write_turn(turn, recorder, status, resolved, ms)
        return

    def after_abandoned() -> None:
        wait([f for f, _ in turn.abandoned], timeout=max(left for _, left in turn.abandoned))
        _write_turn(turn, recorder, status, resolved, ms)

    ctx = contextvars.copy_context()  # the line keeps this request's run fields
    threading.Thread(target=ctx.run, args=(after_abandoned,), name="turn-log", daemon=True).start()


def _write_turn(turn: Turn, recorder: dict, status: str, resolved: Settings | None, ms: int) -> None:
    tokens = tokens_of(recorder)
    usage = _usage(tokens)
    model = recorder["agent"] or (resolved.chat_model if resolved is not None else None)
    crag = [t for t in tokens if t[0] == "crag"]
    fields: dict[str, Any] = {}
    if crag:
        crag_model = next((m for u, m in reversed(recorder["calls"]) if u == "crag"), None) or \
            (resolved.llm_crag_model if resolved is not None else None)
        fields = {"crag_model": crag_model or "-", "crag_input_tokens": sum(t[2] for t in crag),
                  "crag_output_tokens": sum(t[3] for t in crag)}
    if tokens:
        fields["by_model"] = ",".join(f"{u}|{m or '-'}|{i}|{o}" for u, m, i, o in tokens)
    found = turn.found
    log_event(get_logger("agent"), "INFO" if status == "ok" else "WARN", "turn", session=turn.events.session_id,
              tools=",".join(found.tools) or "-", ms=ms, input_tokens=usage.input_tokens, output_tokens=usage.output_tokens, results=len(found.results),
              status=status, model=model or "-", steps=",".join(turn.events.steps) or "-", **fields)


def _save_answer(session_id: str, message_id: str, reply: _Reply, results: list[ResultData]) -> None:
    """The turn's answer row in the feedback store (what a later thumbs up / down refers to); never fails the turn."""
    try:
        from core.storage.feedback_store import FeedbackStore

        out = reply.outcome
        FeedbackStore().save_answer(message_id, session_id, reply.question,
                                    out.final.model_dump(mode="json") if out.final else None, out.text,
                                    [r.id for r in results], out.check.model_dump() if out.check else None)
    except Exception as exc:  # noqa: BLE001
        get_logger("agent").warning("saving the answer failed: %s: %s", type(exc).__name__, exc)


def _run(turn: Turn, message: str, focus_id: str | None, runtime: AgentRuntime | None, keyword: Any, records: Any,
         settings: Settings, use_default_agent: bool = False, search: Any = None) -> Generator[ChatEvent, None, _Reply]:
    question = validate_question(message, settings)
    if runtime is None:  # jev: the picker chooses the chat and CRAG models for this question
        from core.llm.jev import resolve_uses

        settings = resolve_uses(settings, ("chat", "crag"), question)
        runtime = runtime_for(settings) if use_default_agent else default_runtime()
    runtime = dataclasses.replace(runtime, llm=_uncounted(runtime.llm), keyword=keyword or runtime.keyword,
                                  records=records or runtime.records)
    agent, llm, out = runtime.agent, runtime.llm, turn.events
    config = {"configurable": {"thread_id": out.session_id}, "recursion_limit": RECURSION_LIMIT}

    yield out.step("retrieving", "understand", "Understanding your question")
    standalone, searches = question, [question]
    if llm is not None:
        history = _history(agent, config)
        if history:  # a follow-up: the rewrite is a model call
            yield out.step("retrieving", "rephrase", "Rephrasing your question")
        standalone = rewrite_followup(history, question, llm)
        if len(standalone.split()) >= MIN_WORDS_TO_SPLIT:
            searches = split_question(standalone, llm)
        else:
            searches = [standalone]
    known = memory.session_results(out.session_id)
    turn.found.earlier = list(known.values())
    focus = _focus_text(known, focus_id) if focus_id else None
    content = _compose(question, standalone, searches, focus)

    yield out.step("thinking", "search", "Searching the knowledge base")
    draft = yield from stream_answer(turn, runtime, content, config, question, drop_weak=bool(settings.crag_drop_weak))
    if draft.structured is not None and settings.answer_check_enabled:
        yield out.step("thinking", "check", "Checking the answer")
    outcome = yield from check_and_retry(turn, draft, standalone, runtime, settings, search)
    yield from carry_results(turn, outcome)
    yield out.step("writing", "write", "Writing the answer")
    yield out.ev(AnswerEvent, outcome.final)
    if outcome.text:
        yield out.ev(TokenEvent, TokenData(text=outcome.text))
    memory.remember(out.session_id, turn.found.results)
    _remember_answer(agent, config, outcome.text)
    follow_ups = make_follow_ups(llm, standalone, outcome.text, turn.found.results) if outcome.text.strip() else None
    return _Reply(question, outcome, follow_ups, runtime.records)


def _uncounted(llm: Any) -> Any:
    """The model without its own callbacks for this turn: every call's tokens are in `done.usage` already (the
    recorder), so a usage handler attached to the model (evaluation's translator meter) must not count them again."""
    if not getattr(llm, "callbacks", None) or not hasattr(llm, "model_copy"):
        return llm
    try:
        return llm.model_copy(update={"callbacks": None})
    except Exception:  # noqa: BLE001
        return llm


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
