"""Domain tools for the agent. `ALL_TOOLS` is the registry handed to `create_agent`."""

from core.tools.find_api import find_api, find_api_tool
from core.tools.search_knowledge_base import (
    search_knowledge_base,
    search_knowledge_base_tool,
)
from core.tools.suggest_missing_api import suggest_missing_api, suggest_missing_api_tool
from core.tools.who_owns import who_owns, who_owns_tool

ALL_TOOLS = [search_knowledge_base_tool, find_api_tool, who_owns_tool, suggest_missing_api_tool]

__all__ = [
    "ALL_TOOLS",
    "find_api",
    "find_api_tool",
    "search_knowledge_base",
    "search_knowledge_base_tool",
    "suggest_missing_api",
    "suggest_missing_api_tool",
    "who_owns",
    "who_owns_tool",
]
