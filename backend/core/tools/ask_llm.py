"""ask_llm: a plain model call (no retrieval, no tools) for questions no document tool fits. Its answer is model
knowledge, never from the indexed documents."""

from typing import Any

from langchain_core.tools import tool

from core.agent.model import make_chat_model
from core.llm.policy import record_tokens
from core.tools._common import tool_call

MAX_ANSWER_CHARS = 4000
SOURCE = "model knowledge"
SYSTEM = ("You are a helpful assistant. Answer briefly and plainly. You have no access to any company documents: "
          "never claim or imply that your answer comes from documentation.")


def build_model() -> Any:
    """The chat model for this call; tests replace it (no network)."""
    return make_chat_model()


@tool_call("ask_llm", "results")
def ask_llm(question: str, llm: Any = None) -> dict:
    if not question or not question.strip():
        return {"ok": False, "error": "question is empty"}
    model = llm if llm is not None else build_model()
    msg = model.invoke([("system", SYSTEM), ("human", question.strip())])
    try:
        record_tokens("chat", str(getattr(model, "model_name", "") or ""), getattr(msg, "usage_metadata", None))
    except Exception:  # noqa: BLE001  token bookkeeping must never fail the call
        pass
    text = str(getattr(msg, "text", None) or getattr(msg, "content", "") or "").strip()
    if not text:
        return {"ok": False, "error": "the model returned no text"}
    return {"ok": True, "answer": text[:MAX_ANSWER_CHARS], "source": SOURCE}


@tool("ask_llm", parse_docstring=True)
def ask_llm_tool(question: str) -> dict:
    """Ask the language model a general question, answered from its own knowledge.

    Use only when no other tool fits: greetings, small talk, general or off-topic questions. Do not use it for
    anything about the indexed backend APIs, their owners or which documents exist. The answer is NOT from the
    documents: say clearly that it is not.

    Args:
        question: The question as a full standalone sentence in the user's words.
    """
    return ask_llm(question)
