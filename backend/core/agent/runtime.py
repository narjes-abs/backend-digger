"""What an answer turn runs on: the agent, its direct-call models and the stores (`AgentRuntime`), built for one LLM
use by `build_runtime` (the user chat and evaluation both use it), and the chat's process-wide cache of them."""

import threading
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from core.config import Settings, get_settings


@dataclass(frozen=True)
class AgentRuntime:
    """The agent and what one turn calls besides it. `llm`: the use's model for direct calls (query translation,
    follow-ups, the fallback answer); `crag`: the answer check's retry model (None: `llm`); `keyword`: chunk lookup;
    `records`: coverage. Tests build one from fakes."""

    agent: Any
    llm: Any = None
    keyword: Any = None
    records: Any = None
    crag: Any = None

    @property
    def retry_llm(self) -> Any:
        return self.crag if self.crag is not None else self.llm


def build_runtime(use: str, settings: Settings, *, checkpointer: Callable[[], Any], llm_callbacks: list[Any] | None = None,
                  keyword: Any = None, records: Any = None) -> AgentRuntime:
    """The real runtime of LLM use `use`: the agent on the use's model and backup (memory in `checkpointer()`), the
    use's model for direct calls (with `llm_callbacks`, e.g. a usage counter), the CRAG model, and the keyword and
    record stores (the defaults unless given)."""
    from core.agent.agent import build_agent
    from core.agent.model import make_use_model, make_use_pair
    from core.storage import SQLiteRecordStore
    from core.tools._common import keyword_store

    main, backup = make_use_pair(use, settings)
    agent = build_agent(checkpointer(), model=main, backup=backup, use=use, settings=settings,
                        max_tool_calls=settings.agent_max_tool_calls)
    llm = make_use_model(use, settings, callbacks=llm_callbacks)
    crag = make_use_model("crag", settings)
    return AgentRuntime(agent=agent, llm=llm, crag=crag,
                        keyword=keyword if keyword is not None else keyword_store(None),
                        records=records if records is not None else SQLiteRecordStore())


# ---- the chat's runtimes, built on first use ------------------------------------------------------------------------

_lock = threading.Lock()
_default: AgentRuntime | None = None
_by_key: dict[tuple, AgentRuntime] = {}


def _chat_runtime(settings: Settings, keyword: Any = None, records: Any = None) -> AgentRuntime:
    from core.agent.agent import make_checkpointer

    return build_runtime("chat", settings, checkpointer=make_checkpointer, keyword=keyword, records=records)


def default_runtime() -> AgentRuntime:
    """The chat runtime of the env settings."""
    global _default
    with _lock:
        if _default is None:
            _default = _chat_runtime(get_settings())
        return _default


def runtime_key(settings: Settings) -> tuple:
    """What a runtime is built from: the chat and CRAG models, backups and efforts, and the tool-call limit."""
    from core.llm.registry import model_for

    return (*model_for(settings, "chat"), *model_for(settings, "crag"), settings.agent_max_tool_calls)


def runtime_for(settings: Settings) -> AgentRuntime:
    """The chat runtime for a profile whose models, backups, efforts or tool-call limit differ from the env defaults
    (built once per combination, sharing the default runtime's stores); otherwise the default runtime."""
    key = runtime_key(settings)
    if key == runtime_key(get_settings()):
        return default_runtime()
    with _lock:
        if key not in _by_key:
            base = _default
            _by_key[key] = _chat_runtime(settings, base.keyword if base else None, base.records if base else None)
        return _by_key[key]


def reset_runtimes() -> None:
    """Forget the built runtimes (tests)."""
    global _default
    with _lock:
        _default = None
        _by_key.clear()
