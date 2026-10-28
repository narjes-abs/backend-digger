"""Test doubles for the agent: a scripted chat model that streams like a real one (no API calls)."""

from collections.abc import Iterator
from typing import Any

from langchain_core.callbacks import CallbackManagerForLLMRun
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, AIMessageChunk, BaseMessage
from langchain_core.outputs import ChatGeneration, ChatGenerationChunk, ChatResult
from pydantic import Field


def tool_msg(*calls: tuple[str, dict], text: str = "", usage: dict | None = None) -> AIMessage:
    """An AI message that asks for tools: tool_msg(("find_api", {"method_or_path": "POST /x"})). With `usage` it
    reports those input / output tokens (a structured-output reply: tool_msg(("AgentAnswer", {...}), usage=...))."""
    return AIMessage(content=text, tool_calls=[{"name": n, "args": a, "id": f"call_{i}"} for i, (n, a) in enumerate(calls)],
                     usage_metadata={**usage, "total_tokens": usage["input_tokens"] + usage["output_tokens"]} if usage else None)


def counted_llm(*replies: Any, use: str = "crag", model_id: str = "anthropic/claude-haiku-5.5") -> Any:
    """A direct-call model of LLM use `use` as production builds it (`FallbackChatModel`, no backup) over scripted
    replies: its calls note their tokens under `model_id` in the turn's recorder."""
    from core.llm.fallback import FallbackChatModel

    return FallbackChatModel(main=ScriptedChatModel(script=list(replies)), use=use, main_id=model_id)


class ScriptedChatModel(BaseChatModel):
    """Returns the scripted replies in order. An Exception in the script is raised instead. `seen` records the
    messages of every call. `with_structured_output` is not supported (query translation then falls back)."""

    script: list[Any] = Field(default_factory=list)
    seen: list[list[BaseMessage]] = Field(default_factory=list)
    calls: int = 0
    bound: list[tuple[list[str], Any]] = Field(default_factory=list)  # (tool names, tool_choice) of every bind

    @property
    def _llm_type(self) -> str:
        return "scripted"

    def bind_tools(self, tools: Any, **kwargs: Any) -> "ScriptedChatModel":
        self.bound.append(([getattr(t, "name", None) or getattr(t, "__name__", str(t)) for t in tools],
                           kwargs.get("tool_choice")))
        return self

    def _next(self, messages: list[BaseMessage]) -> AIMessage:
        self.seen.append(list(messages))
        item = self.script[min(self.calls, len(self.script) - 1)]
        self.calls += 1
        if isinstance(item, Exception):
            raise item
        return item

    def _generate(self, messages: list[BaseMessage], stop: list[str] | None = None,
                  run_manager: CallbackManagerForLLMRun | None = None, **kwargs: Any) -> ChatResult:
        return ChatResult(generations=[ChatGeneration(message=self._next(messages))])

    def _stream(self, messages: list[BaseMessage], stop: list[str] | None = None,
                run_manager: CallbackManagerForLLMRun | None = None, **kwargs: Any) -> Iterator[ChatGenerationChunk]:
        msg = self._next(messages)
        usage = {"input_tokens": 10, "output_tokens": 5, "total_tokens": 15}
        if msg.tool_calls:
            chunks = [AIMessageChunk(content="", tool_call_chunks=[
                {"name": c["name"], "args": __import__("json").dumps(c["args"]), "id": c["id"], "index": i}
                for i, c in enumerate(msg.tool_calls)], usage_metadata=usage)]
        else:
            words = str(msg.content).split(" ")
            chunks = [AIMessageChunk(content=w + (" " if i < len(words) - 1 else "")) for i, w in enumerate(words)]
            chunks[-1].usage_metadata = usage  # type: ignore[assignment]
        for c in chunks:
            yield ChatGenerationChunk(message=c)


# ---- a tiny knowledge base and stub tools with the real tool names ------------------------------------------------

from langchain_core.runnables import RunnableLambda
from langchain_core.tools import tool

CHUNKS = {
    "api:0": ("paths./v2/checkout\npost.summary: Checkout a cart\npost.description: Pays for the cart and creates the order.\n"
              + "post.responses.201.description: Order created\npost.responses.402.description: Payment failed",
              {"source": "acme-openapi.json", "type": "json", "location": "paths./v2/checkout", "path": "/v2/checkout",
               "method": "POST", "api_key": "POST /v2/checkout", "apis_mentioned": "POST /v2/checkout",
               "indexed_at": "2026-10-22T09:28:45.840Z"}),
    "doc:0": ("Owner team: Storefront. Platforms: web and mobile (iOS, Android).\n"
              + "The client calls `POST /v2/checkout` with a payment method id.\n"
              + "`GET /v2/payments/cards` is deprecated; use payment-methods.",
              {"source": "checkout-flow.md", "type": "md", "location": "document", "team": "Storefront",
               "platforms": "web,mobile,iOS,Android", "apis_mentioned": "POST /v2/checkout,GET /v2/payments/cards",
               "indexed_at": "2026-10-22T09:28:48.856Z"}),
    "faq:0": ("Shipping takes three days.", {"source": "faq.md", "type": "md", "location": "document"}),
}


def hit(id_: str, score: float, weak: bool = False) -> dict:
    text, meta = CHUNKS[id_]
    return {"id": id_, "source": meta["source"], "location": meta["location"], "api_key": meta.get("api_key"),
            "team": meta.get("team"), "score": score, "weak": weak, "snippet": text[:80]}


@tool("search_knowledge_base")
def stub_search(query: str) -> dict:
    """Search the knowledge base."""
    return {"ok": True, "query": query, "mode": "hybrid", "filters": {}, "no_good_match": False,
            "results": [hit("api:0", 0.9), hit("doc:0", 0.7), hit("faq:0", 0.1, weak=True)]}


@tool("find_api")
def stub_find_api(method_or_path: str) -> dict:
    """Look up an endpoint."""
    return {"ok": True, "found": False, "query": method_or_path, "results": [], "message": "not found"}


@tool("who_owns")
def stub_who_owns(api_or_topic: str) -> dict:
    """Owner lookup that fails."""
    return {"ok": False, "error": "RuntimeError: store offline"}


@tool("suggest_missing_api")
def stub_suggest(feature: str, proposed_endpoint: str | None = None) -> dict:
    """Suggest."""
    return {"ok": True, "feature": feature, "enough_info": True, "covered_terms": ["checkout"], "missing_terms": ["gift"],
            "proposal": {"method": "POST", "path": "/v2/gift-cards"},
            "near_apis": [{**hit("api:0", 0.8), "api_key": "POST /v2/checkout"}]}


@tool("broken_tool")
def stub_broken(x: str) -> dict:
    """Raises."""
    raise RuntimeError("boom")


STUB_TOOLS = [stub_search, stub_find_api, stub_who_owns, stub_suggest, stub_broken]


class TranslatorLLM:
    """Stands in for the chat model in query translation: returns fixed structured answers. For the answer check's
    retry it returns the `answers` in order (dicts of AgentAnswer fields; an Exception is raised; a callable is called first) and `retry_queries`
    for the extra search; `rewrite_inputs` and `retry_prompts` record what it was asked."""

    def __init__(self, rewrite: str | None = None, queries: list[str] | None = None, answers: list | None = None,
                 retry_queries: list[str] | None = None):
        self.rewrite, self.queries = rewrite, queries or []
        self.answers, self.retry_queries = list(answers or []), retry_queries or []
        self.rewrite_inputs: list[str] = []
        self.retry_prompts: list = []
        self.retry_schemas: list = []

    def _rewrite(self, x):
        from core.retrieval.query_translation import StandaloneQuestion

        text = x.to_string() if hasattr(x, "to_string") else str(x)
        self.rewrite_inputs.append(text)
        question = self.rewrite or (x["question"] if isinstance(x, dict) else text.rsplit("Latest message: ", 1)[-1])
        return StandaloneQuestion(question=question)

    def _answer(self, schema, x):
        self.retry_prompts.append(x)
        self.retry_schemas.append(schema)
        if not self.answers:
            return None
        item = self.answers.pop(0)
        if callable(item):  # e.g. a slow model: blocks, then returns the answer
            item = item()
        if isinstance(item, Exception):
            raise item
        return schema.model_validate(item)

    def with_structured_output(self, schema, **kwargs):
        from core.agent.turn import RetryQueries
        from core.retrieval.query_translation import StandaloneQuestion, SubQueries

        if schema is StandaloneQuestion:
            return RunnableLambda(self._rewrite)
        if schema is SubQueries:
            return RunnableLambda(lambda x: SubQueries(queries=self.queries))
        if schema is RetryQueries:
            return RunnableLambda(lambda x: RetryQueries(queries=self.retry_queries))
        if getattr(schema, "__name__", "") == "AgentAnswer":
            return RunnableLambda(lambda x: self._answer(schema, x))
        raise NotImplementedError


def make_env(tmp_data_dir, script, llm=None):
    """(kwargs for chat(), model, agent): a runtime with a fake agent over the stub tools, a real keyword store and
    record store."""
    from langgraph.checkpoint.memory import InMemorySaver

    from core.agent.agent import build_agent
    from core.agent.runtime import AgentRuntime
    from core.storage import SQLiteKeywordStore, SQLiteRecordStore

    kw = SQLiteKeywordStore(tmp_data_dir / "kw.sqlite")
    ids = list(CHUNKS)
    kw.upsert(ids, [CHUNKS[i][0] for i in ids], [CHUNKS[i][1] for i in ids])
    rec = SQLiteRecordStore(tmp_data_dir / "rec.sqlite")
    rec.insert("documents", {"doc_id": "d1", "source": "acme-openapi.json", "type": "json", "status": "indexed",
                             "indexed_at": "2026-10-22T09:28:45.840Z"})
    rec.insert("documents", {"doc_id": "d2", "source": "broken.json", "type": "json", "status": "failed", "indexed_at": ""})
    model = ScriptedChatModel(script=script)
    agent = build_agent(InMemorySaver(), tools=STUB_TOOLS, model=model)
    runtime = AgentRuntime(agent=agent, llm=llm if llm is not None else TranslatorLLM(), keyword=kw, records=rec)
    return {"runtime": runtime}, model, agent


class AnswerLLM:
    """Chat model stand-in with only `stream` (the tools-free fallback answer); structured output unsupported."""

    def __init__(self, text: str = "Best effort answer from the results."):
        self.text, self.seen = text, []

    def stream(self, messages):
        from langchain_core.messages import AIMessageChunk

        self.seen.append(messages)
        for w in self.text.split(" "):
            yield AIMessageChunk(content=w + " ")

    def with_structured_output(self, _):
        raise NotImplementedError
