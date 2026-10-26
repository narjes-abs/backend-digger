"""The LangChain agent: `create_agent` with the domain tools, the system prompt, a SQLite checkpointer and the
structured final answer (`AgentAnswer`, written as a tool call through `ToolStrategy`)."""

import json
import sqlite3
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
from typing import Any

from langchain.agents import create_agent
from langchain.agents.middleware import AgentMiddleware, ToolCallLimitMiddleware
from langchain.agents.structured_output import ToolStrategy
from langchain_core.messages import ToolMessage
from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer
from langgraph.checkpoint.sqlite import SqliteSaver

from core.agent.answer import AgentAnswer
from core.config import Settings, get_settings
from core.tools import ALL_TOOLS
from core.tools._common import for_model

SYSTEM_PROMPT_PATH = Path(__file__).with_name("system_prompt.md")
GRADED_TOOLS = ("search_knowledge_base", "who_owns", "suggest_missing_api")

_turn_settings: ContextVar[Settings | None] = ContextVar("turn_settings", default=None)


@contextmanager
def use_turn_settings(settings: Settings | None) -> Iterator[None]:
    """The settings of the chat turn being answered, seen by the agent's middleware (the agent itself is built once
    and shared, so per-turn settings such as `crag_drop_weak` travel this way)."""
    token = _turn_settings.set(settings)
    try:
        yield
    finally:
        _turn_settings.reset(token)


def current_turn_settings() -> Settings | None:
    """The settings set by `use_turn_settings` (None outside a chat turn)."""
    return _turn_settings.get()


def _drop_weak_on() -> bool:
    settings = _turn_settings.get()
    if settings is None:
        try:
            from core.profiles import resolve_settings

            settings = resolve_settings()
        except Exception:  # noqa: BLE001  no readable profile: the env default
            settings = get_settings()
    return bool(getattr(settings, "crag_drop_weak", True))


class DropWeakResults(AgentMiddleware):
    """Corrective RAG grading (`crag_drop_weak`): the model reads the retrieval tools' results without weak hits
    (`core.tools._common.for_model`). The `ToolMessage` content is the graded JSON; its `artifact` keeps the full
    result, which the chat stream reads, so `source` / `tool_result` events and the answer check see every hit."""

    def wrap_tool_call(self, request: Any, handler: Callable[[Any], Any]) -> Any:
        msg = handler(request)
        if not isinstance(msg, ToolMessage) or msg.status == "error" or request.tool_call["name"] not in GRADED_TOOLS \
                or not isinstance(msg.content, str) or not _drop_weak_on():
            return msg
        try:
            full = json.loads(msg.content)
        except ValueError:
            return msg
        graded = for_model(request.tool_call["name"], full) if isinstance(full, dict) else full
        if graded is full:
            return msg
        return msg.model_copy(update={"content": json.dumps(graded, ensure_ascii=False, default=str), "artifact": full})


class RealToolLimit(ToolCallLimitMiddleware):
    """Tool-call limit over the real tools only: the structured answer (`AgentAnswer` call) is neither counted nor
    blocked. Uses the private `_matches_tool_filter` hook of LangChain 1.4.x (pinned by tests/test_agent_chat.py)."""

    def _matches_tool_filter(self, tool_call: Any) -> bool:
        return tool_call["name"] != AgentAnswer.__name__ and super()._matches_tool_filter(tool_call)


def load_system_prompt() -> str:
    return SYSTEM_PROMPT_PATH.read_text(encoding="utf-8").strip()


def make_checkpointer(path: str | Path | None = None, settings: Settings | None = None) -> SqliteSaver:
    """SqliteSaver at data/db/checkpoints.sqlite. The connection is shared by request threads (the API streams
    from a thread pool), so `check_same_thread=False`; SqliteSaver serialises its own statements with a lock."""
    target = Path(path) if path else (settings or get_settings()).db_dir / "checkpoints.sqlite"
    target.parent.mkdir(parents=True, exist_ok=True)
    return SqliteSaver(sqlite3.connect(str(target), check_same_thread=False), serde=checkpoint_serde())


def checkpoint_serde() -> JsonPlusSerializer:
    """Checkpoint serializer that knows the structured answer type (the agent state keeps the last
    `structured_response`); everything else stays on LangGraph's built-in list of safe types."""
    # strict allowlist: any NEW custom type stored in the agent state must be added here, or it will not load
    return JsonPlusSerializer(allowed_msgpack_modules=[(AgentAnswer.__module__, AgentAnswer.__name__)])


def fallback_middleware(use: str, backup: Any, settings: Settings | None = None) -> list[Any]:
    """[ProviderFallbackMiddleware] for an agent of LLM use `use`: the backup on provider errors (none when `backup`
    is None) and a note of the model that answered (`done.model`, turn line `model=`)."""
    from core.llm.fallback import ProviderFallbackMiddleware
    from core.llm.registry import USE_BY_KEY, model_for

    main_id, backup_id, _effort = model_for(settings or get_settings(), use)
    return [ProviderFallbackMiddleware(backup, use=use, main_id=main_id, backup_id=backup_id if backup is not None else "",
                                       area=USE_BY_KEY[use].area)]


def build_agent(checkpointer: Any, tools: Sequence[Any] = ALL_TOOLS, model: Any = None,
                max_tool_calls: int | None = None, backup: Any = None, use: str = "chat",
                settings: Settings | None = None) -> Any:
    """Agent that remembers one conversation per `thread_id` in `checkpointer`. `model=None` -> the chat model on
    OpenRouter (needs OPENROUTER_API_KEY and CHAT_MODEL); tests pass a fake chat model. At most `max_tool_calls` tool calls per
    answer (setting AGENT_MAX_TOOL_CALLS, default 4): further calls are blocked with a message that tells the model
    to answer from what it has. The final answer is an `AgentAnswer` tool call; `RealToolLimit` does not count it, so
    the answer is never blocked after `max_tool_calls` searches. `DropWeakResults` keeps weak hits out of what the
    model reads (setting `crag_drop_weak`). `backup` is tried when the model's provider fails
    (`ProviderFallbackMiddleware`, provider errors only; `use` names the LLM use whose ids `settings` hold);
    `model=None` builds the use's model and backup."""
    limit = max_tool_calls if max_tool_calls is not None else get_settings().agent_max_tool_calls
    if model is None:
        from core.agent.model import make_use_pair

        model, backup = make_use_pair(use, settings)
    return create_agent(model, list(tools), system_prompt=load_system_prompt(), checkpointer=checkpointer,
                        response_format=ToolStrategy(AgentAnswer),
                        middleware=[*fallback_middleware(use, backup, settings),
                                    RealToolLimit(run_limit=limit, exit_behavior="continue"), DropWeakResults()])
