"""What an answer turn runs on: the agent, its direct-call models and the stores (`AgentRuntime`), built for one LLM
use by `build_runtime` (the user chat and evaluation both use it), and the chat's process-wide cache of them."""

import threading
from collections import OrderedDict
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
_by_key: OrderedDict[tuple, AgentRuntime] = OrderedDict()  # least recently used first
MAX_PROFILE_RUNTIMES = 8  # the conversations live in the checkpoint file, so an evicted runtime loses nothing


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
    """Every setting a runtime is built from: the chat and CRAG models, backups and efforts, the tool-call limit, the
    request timeout (the models' clients) and the backup cooldown."""
    from core.llm.registry import model_for

    return (*model_for(settings, "chat"), *model_for(settings, "crag"), settings.agent_max_tool_calls,
            settings.request_timeout, settings.llm_backup_cooldown_s)


def runtime_for(settings: Settings) -> AgentRuntime:
    """The chat runtime for a profile whose `runtime_key` settings differ from the env defaults (built once per
    combination, sharing the default runtime's stores; the `MAX_PROFILE_RUNTIMES` most recently used are kept);
    otherwise the default runtime."""
    key = runtime_key(settings)
    if key == runtime_key(get_settings()):
        return default_runtime()
    with _lock:
        if key in _by_key:
            _by_key.move_to_end(key)
            return _by_key[key]
        base = _default
        runtime = _by_key[key] = _chat_runtime(settings, base.keyword if base else None, base.records if base else None)
        while len(_by_key) > MAX_PROFILE_RUNTIMES:
            _by_key.popitem(last=False)
        return runtime


def reset_runtimes() -> None:
    """Forget the built runtimes (tests)."""
    global _default
    with _lock:
        _default = None
        _by_key.clear()
