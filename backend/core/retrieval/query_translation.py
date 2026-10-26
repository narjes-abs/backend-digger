"""Query translation: make a follow-up standalone, and split a broad question into a few searches.

Both take the chat model as an argument (tests pass a fake). Any model failure falls back to the original question,
so retrieval still runs.
"""

from collections.abc import Sequence
from typing import Any

from langchain_core.prompts import ChatPromptTemplate
from pydantic import BaseModel, Field

from core.logs import get_logger

MAX_TURNS = 6  # last messages (user + assistant) shown to the rewriter
MAX_TURN_CHARS = 600
MAX_SUBQUERIES = 3


class StandaloneQuestion(BaseModel):
    question: str = Field(description="The user's latest question rewritten so it is understandable without the "
                                      "chat history; identical to the latest question when it is already standalone.")


class SubQueries(BaseModel):
    queries: list[str] = Field(default_factory=list, description=(
        "0 to 3 short, self-contained search queries, one per distinct information need. Empty when the question "
        "asks for a single thing."))


_REWRITE = ChatPromptTemplate.from_messages([
    ("system", (
     "You rewrite the latest user message of a chat about a company's backend APIs into one standalone question. "
     "Use the chat history only to fill in what the message leaves out (the feature, API or platform being "
     "discussed). Keep the user's wording and language. If the message is already clear on its own, return it "
     "exactly unchanged. Never answer the question and never add facts that are not in the history.")),
    ("human", "Chat history:\n{history}\n\nLatest message: {question}"),
])

_SPLIT = ChatPromptTemplate.from_messages([
    ("system", (
     "You prepare searches over API documentation. If the question bundles several distinct information needs "
     "(for example a feature that needs several APIs, or several features), return 2 or 3 short self-contained "
     "search queries, one per need. If it asks for one thing, return an empty list. Never more than 3 queries.")),
    ("human", "{question}"),
])


def _turn(item: Any) -> tuple[str, str]:
    if isinstance(item, dict):
        role, content = item.get("role", "user"), item.get("content", "")
    elif isinstance(item, tuple) and len(item) == 2:
        role, content = item
    else:  # LangChain message
        role, content = getattr(item, "type", "user"), getattr(item, "content", "")
    role = {"human": "user", "ai": "assistant"}.get(str(role), str(role))
    return role, str(content)[:MAX_TURN_CHARS]


def rewrite_followup(history: Sequence[Any], question: str, llm: Any) -> str:
    """Standalone version of `question` using the last turns of `history` (dicts with role/content, (role, text)
    tuples or LangChain messages). No history -> returned unchanged without a model call."""
    if not history or not question.strip():
        return question
    lines = "\n".join(f"{r}: {c}" for r, c in (_turn(t) for t in list(history)[-MAX_TURNS:]))
    try:
        out = (_REWRITE | llm.with_structured_output(StandaloneQuestion)).invoke({"history": lines, "question": question})
        rewritten = (out.question if isinstance(out, StandaloneQuestion) else str(out.get("question", ""))).strip()
    except Exception as exc:  # noqa: BLE001
        get_logger("agent").warning("rewrite_followup failed: %s: %s", type(exc).__name__, exc)
        return question
    return rewritten or question


def split_question(question: str, llm: Any) -> list[str]:
    """0-3 sub-queries for a broad question; `[question]` when it asks for one thing (or the model fails)."""
    if not question.strip():
        return [question]
    try:
        out = (_SPLIT | llm.with_structured_output(SubQueries)).invoke({"question": question})
        raw = out.queries if isinstance(out, SubQueries) else list(out.get("queries", []))
    except Exception as exc:  # noqa: BLE001
        get_logger("agent").warning("split_question failed: %s: %s", type(exc).__name__, exc)
        return [question]
    queries = list(dict.fromkeys(q.strip() for q in raw if isinstance(q, str) and q.strip()))[:MAX_SUBQUERIES]
    return queries if len(queries) >= 2 else [question]
