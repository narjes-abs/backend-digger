"""run_eval(): answer every test question with an answerer, score it (retrieval + RAGAs), store the run."""

import dataclasses
import json
import threading
import time
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from typing import Any, Literal

from langchain_core.callbacks import UsageMetadataCallbackHandler
from pydantic import BaseModel, Field, field_validator, model_validator

from core.config import Settings, get_settings
from core.eval import simple_rag
from core.eval.compare import GROUPS, id_of_testset, status_for
from core.eval.ragas_metrics import (
    ALL_METRICS,
    METRICS,
    RagasInput,
    RowScores,
    Scorer,
    ragas_scorer,
    score_rows,
    single_call_scorer,
)
from core.eval.retrieval_metrics import retrieval_metrics
from core.eval.run_store import EvalRunStore
from core.eval.testset import TestItem, expected_tools_of, load_testset
from core.eval.tool_metrics import ROW_METRICS, score_tools, tools_summary
from core.llm.fallback import use_recorder
from core.llm.registry import BY_ID, JEV, other_than, price
from core.logs import get_logger
from core.logs.run_context import run_context, submit_in_context
from core.profiles import ProfileNotFound, resolve_settings
from core.profiles.schema import overlay
from core.profiles.store import ProfileStore
from core.retrieval import Stores
from core.stats import mean
from core.timeutil import now_s as _now

WEAKEST_COUNT = 3
WEAK_BELOW = 0.8
ANSWER_METRICS = ("faithfulness", "answer_relevancy", "semantic_similarity", "factual_correctness")  # RAGAs metrics that read the generated answer
CHECKED = ("pass", "retried", "partial")  # answer-check statuses that count as checked (skipped does not)


def answer_format_of(answerer: str) -> str:
    """`structured-v1`: the agent writes the structured answer (checked, retried); else free text. Runs stored
    without the field are free text (they predate the structured answer)."""
    return "structured-v1" if answerer == "agent" else "free-text"


class EvalConfig(BaseModel):
    answerer: Literal["simple_rag", "agent", "none"] = "simple_rag"
    answer_model: str | None = None  # per-run evaluation models; None = the default of the settings
    answer_backup: str | None = None
    answer_effort: str | None = None
    judge_model: str | None = None
    judge_backup: str | None = None
    judge_effort: str | None = None
    judge_mode: Literal["single", "ragas"] = "single"  # single: one judge call per question; ragas: stock RAGAs metrics
    crag: bool = True  # agent only: False turns corrective RAG off for the run (weak hits kept, no answer-check retry)
    modes: list[str] = Field(default_factory=lambda: ["hybrid"], min_length=1)
    k: int | None = Field(default=None, ge=1, le=50)
    fusion_weight: float | None = Field(default=None, ge=0, le=1)
    profile_id: str | None = None  # pipeline profile to run on (default: the active one)
    groups: list[Literal["retrieval", "ragas", "tools"]] = Field(default_factory=lambda: ["retrieval", "ragas"], min_length=1)
    # which RAGAs metrics to score (None = the four standard ones; the two answer-vs-reference ones are opt-in); ignored unless the ragas group is chosen
    ragas_metrics: list[Literal["faithfulness", "answer_relevancy", "context_precision", "context_recall",
                                "semantic_similarity", "factual_correctness"]] | None = None

    @field_validator("ragas_metrics")
    @classmethod
    def _ragas_metrics_subset(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        if not v:
            raise ValueError("choose at least one RAGAs metric")
        return [m for m in ALL_METRICS if m in v]  # deduped, canonical order

    @model_validator(mode="after")
    def _models_are_known(self) -> "EvalConfig":
        for part in ("answer", "judge"):
            model, backup, effort = (getattr(self, f"{part}_{f}") for f in ("model", "backup", "effort"))
            for m in (model, backup):
                if m is not None and m != JEV and m not in BY_ID:  # jev is a selector, resolved per run
                    raise ValueError(f"unknown {part} model: {m}")
            if model and model == backup:
                raise ValueError(f"the {part} backup model must differ from the {part} model")
            if effort is not None and effort not in ("", "low", "medium", "high"):
                raise ValueError(f"unknown {part} reasoning effort: {effort}")
        return self

    @model_validator(mode="after")
    def _tools_need_the_agent(self) -> "EvalConfig":
        if "tools" in self.groups and self.answerer != "agent":
            raise ValueError("the tools group needs the agent answerer (only the agent calls tools)")
        return self


def _with_run_models(settings: Settings, cfg: "EvalConfig") -> Settings:
    """`settings` with the models this run chose for answering and judging (the rest keeps its default). A chosen
    model that equals the default backup gets another backup, so the pair always differs."""
    changes: dict[str, Any] = {}
    for part in ("answer", "judge"):
        model, backup, effort = (getattr(cfg, f"{part}_{f}") for f in ("model", "backup", "effort"))
        if model is not None:
            changes[f"llm_eval_{part}_model"] = model
            if backup is None and model == getattr(settings, f"llm_eval_{part}_backup"):
                backup = other_than(model)
        if backup is not None:
            changes[f"llm_eval_{part}_backup"] = backup
        if effort is not None:
            changes[f"llm_eval_{part}_effort"] = effort
    return dataclasses.replace(settings, **changes) if changes else settings


def _profile_record(profile_id: str | None, settings: Settings | None) -> dict[str, Any]:
    """{id, name, values} of the profile a run uses (recorded in the run config, so the run stays comparable after
    the profile changes). Falls back to the env values when profiles cannot be read and `settings` was given."""
    from core.profiles import schema as profile_schema

    env = settings or get_settings()
    try:
        if not profile_id and not (env.db_dir / "profiles.sqlite").exists():
            raise ProfileNotFound("no profiles yet")
        p = ProfileStore(settings=env).get(profile_id)
        return {"id": p["id"], "name": p["name"], "values": p["values"]}
    except Exception:
        if profile_id:
            raise
        return {"id": "default", "name": "default", "values": profile_schema.settings_to_values(env)}




def _cost(tokens_in: int, tokens_out: int, price_in: float, price_out: float) -> float:
    return (tokens_in * price_in + tokens_out * price_out) / 1_000_000


def _model_cost(model: str | None, tokens_in: int, tokens_out: int, fallback: str) -> float:
    """Dollars of tokens spent by `model` (registry prices; unknown -> priced as `fallback`)."""
    return _cost(tokens_in, tokens_out, *price(model or fallback, fallback))


def _handler_cost(handler: UsageMetadataCallbackHandler, fallback: str) -> float:
    """Dollars of the calls a usage handler counted, each model at its own price (keys are the provider's names)."""
    return sum(_model_cost(name, u.get("input_tokens", 0), u.get("output_tokens", 0), fallback)
               for name, u in handler.usage_metadata.items())


def _usage_totals(handler: UsageMetadataCallbackHandler) -> tuple[int, int]:
    i = sum(u.get("input_tokens", 0) for u in handler.usage_metadata.values())
    o = sum(u.get("output_tokens", 0) for u in handler.usage_metadata.values())
    return i, o


def new_run_id() -> str:
    return datetime.now(UTC).strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:4]


def summarize(rows: list[dict[str, Any]], groups: list[str], cost: float, tokens: dict[str, int],
              tool_results: list[tuple[dict[str, Any] | None, int]] | None = None,
              ragas_names: tuple[str, ...] = METRICS) -> dict[str, Any]:
    summary: dict[str, Any] = {}
    status: dict[str, str] = {}
    for g in ("retrieval", "ragas", "tools"):
        if g not in groups:
            continue
        summary[g] = {}
        tool_sum = tools_summary(tool_results or []) if g == "tools" else {}
        for name in (ragas_names if g == "ragas" else GROUPS[g]):
            val = tool_sum.get(name) if g == "tools" else mean([(r["metrics"] or {}).get(name) for r in rows])
            summary[g][name] = val
            if (st := status_for(name, val)):
                status[name] = st
    scored = []
    for r in rows:
        v = [x for x in (r["metrics"] or {}).values() if x is not None]
        if v:
            scored.append((sum(v) / len(v), r["question_id"]))
    scored.sort()
    summary["status"] = status
    summary["weakest"] = [qid for m, qid in scored[:WEAKEST_COUNT] if m < WEAK_BELOW]
    summary["cost_usd"] = round(cost, 5)
    summary["tokens"] = tokens
    ms = [r["ms"] for r in rows if r.get("ms") is not None]
    summary["ms_avg"] = round(sum(ms) / len(ms)) if ms else 0
    summary["answer_check"] = answer_check_summary(rows)
    return summary


def answer_check_summary(rows: list[dict[str, Any]]) -> dict[str, float] | None:
    """Shares (percent) of the checked questions that passed first try, needed a retry, or ended partial; None when
    no question had a check (simple RAG answerer, or every check skipped)."""
    statuses = [(r.get("answer_check") or {}).get("status") for r in rows]
    checked = [st for st in statuses if st in CHECKED]
    if not checked:
        return None
    share = lambda st: round(100 * checked.count(st) / len(checked), 1)
    return {"pass_first_pct": share("pass"), "retried_pct": share("retried"), "partial_pct": share("partial")}


def _default_agent_env(settings: Settings, translate_handler: UsageMetadataCallbackHandler) -> dict[str, Any]:
    """What `chat()` needs for evaluation: the real agent on the `eval_answer` model (and its backup) with an
    in-memory checkpointer (eval sessions stay out of the chat history database), a second `eval_answer` model for
    query translation and follow-ups whose token usage is counted by `translate_handler` (the `done` event's usage
    covers only the agent's own calls and the CRAG retry), the CRAG model, the keyword store and records."""
    from langgraph.checkpoint.memory import InMemorySaver

    from core.agent.agent import build_agent
    from core.agent.model import make_use_model, make_use_pair
    from core.storage import SQLiteRecordStore
    from core.tools._common import keyword_store

    main, backup = make_use_pair("eval_answer", settings)
    return {"agent": build_agent(InMemorySaver(), model=main, backup=backup, use="eval_answer", settings=settings,
                                 max_tool_calls=settings.agent_max_tool_calls),
            "llm": make_use_model("eval_answer", settings, callbacks=[translate_handler]),
            "crag_llm": make_use_model("crag", settings),
            "keyword": keyword_store(None), "records": SQLiteRecordStore(), "settings": settings}


_SNIPPET_KEYS = {"snippet", "score"}


def tool_facts(name: str, args: dict[str, Any], result: dict[str, Any]) -> str:
    """The part of a tool result that no chunk text carries, as one RAGAs context: what the agent saw from
    `who_owns` (team), `find_api` (found / not found, status), `suggest_missing_api` (covered and missing terms,
    enough_info) and `search_knowledge_base` (no_good_match, weak flags). Passage snippets are left out: the chunks
    themselves are contexts already. Without this, an answer such as "Owner: Storefront" or "not documented" would
    count as unsupported even though the tool said exactly that."""
    def strip(v: Any) -> Any:
        if isinstance(v, dict):
            return {k: strip(x) for k, x in v.items() if k not in _SNIPPET_KEYS and x not in (None, [], "")}
        if isinstance(v, list):
            return [strip(x) for x in v]
        return v

    text = f"Tool result of {name}({json.dumps(args, ensure_ascii=False, default=str)}): " + json.dumps(
        strip(result), ensure_ascii=False, default=str)
    items = result.get("results") or result.get("near_apis") or []
    if name == "search_knowledge_base" and (result.get("no_good_match") or (items and all(i.get("weak") for i in items))):
        text += " The knowledge base has no good match for this search: it has no information that answers it."
    elif name == "find_api" and result.get("found") is False:
        text += " The knowledge base has no documentation for this endpoint."
    elif name == "suggest_missing_api" and result.get("enough_info") is False:
        text += " The knowledge base has no API that clearly covers this feature."
    return text


def _answer_with_agent(item: TestItem, row: dict[str, Any], run_id: str, env: dict[str, Any],
                       state: dict[str, Any], lock: threading.Lock) -> list[simple_rag.Context]:
    """Ask the agent one question in a fresh session. Fills the row's answer, tool calls and error; returns the
    chunks the agent retrieved (full text from the keyword store when it has them, else the event snippet)."""
    from core.agent.chat import chat

    parts: list[str] = []
    sources: list[Any] = []
    facts: list[str] = []
    calls: dict[str, Any] = {}
    usage = None
    model = None
    for ev in chat(f"eval-{run_id}-{item.id}", item.question, None, **env):
        if ev.type == "tool_call":
            row["tools"]["called"].append({"name": ev.data.name, "args": ev.data.args})
            calls[ev.data.call_id] = ev.data.args
        elif ev.type == "token":
            parts.append(ev.data.text)
        elif ev.type == "source":
            sources.append(ev.data)
        elif ev.type == "tool_result" and ev.data.ok:
            facts.append(tool_facts(ev.data.name, calls.get(ev.data.call_id, {}), ev.data.result))
        elif ev.type == "error":
            row["error"] = f"{ev.data.code}: {ev.data.message}"[:200]
        elif ev.type == "done":
            usage = ev.data.usage
            model = ev.data.model
            check = ev.data.answer_check
            row["answer_check"] = ({"status": check.status, "attempts": check.attempts, "reasons": list(check.reasons)}
                                   if check else None)
    row["answer"] = "".join(parts).strip()
    row["model"] = model
    if usage:
        cost = _model_cost(model, usage.input_tokens, usage.output_tokens, state["answer_model"])
        with lock:
            state["tokens_in"] += usage.input_tokens
            state["tokens_out"] += usage.output_tokens
            state["cost"] += cost
    keyword = env.get("keyword")
    chunks = keyword.get_many([s.id for s in sources]) if keyword is not None and sources else {}
    out = []
    for s in sources:
        text, meta = chunks.get(s.id, (s.snippet, {}))
        out.append(simple_rag.Context(id=s.id, source=meta.get("source") or s.title, location=meta.get("location") or s.location,
                                      api_key=meta.get("api_key"), score=s.score, text=text,
                                      apis_mentioned=meta.get("apis_mentioned")))
    row["_facts"] = facts
    return out


def default_run_label(answerer: str, chat_model: str | None) -> str:
    """Standard run name: short answer model and answerer type, e.g. "gpt-5-mini · simple_rag"."""
    model = (chat_model or "").rsplit("/", 1)[-1]
    return f"{model} · {answerer}" if model else answerer


def run_eval(
    config: EvalConfig | dict[str, Any],
    label: str = "",
    *,
    stores: Stores,
    testset: list[TestItem] | None = None,
    store: EvalRunStore | None = None,
    run_id: str | None = None,
    settings: Settings | None = None,
    chat_llm: Any = None,
    judge_llm: Any = None,
    embeddings: Any = None,
    scorer: Scorer | None = None,
    on_progress: Callable[[int, int], None] | None = None,
    max_cost_usd: float | None = None,
    workers: int = 4,
    agent_env: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Run the test set and return the run dict (also saved to `store` when given). Rows that fail carry an
    `error`; the run is `failed` only when the cost cap stopped it or nothing could be run at all."""
    cfg = config if isinstance(config, EvalConfig) else EvalConfig.model_validate(config)
    profile = _profile_record(cfg.profile_id, settings)
    settings = resolve_settings(profile["id"]) if settings is None else (
        overlay(settings, profile["values"]) if cfg.profile_id else settings)
    items = testset if testset is not None else load_testset()
    if not items:
        raise ValueError("the test set is empty; add questions first")
    k = cfg.k or settings.retrieval_k
    use_ragas = "ragas" in cfg.groups
    ragas_names = tuple(cfg.ragas_metrics) if (use_ragas and cfg.ragas_metrics) else METRICS
    # an answer is only needed for the RAGAs answer metrics (context precision and recall do not use it)
    generate = cfg.answerer == "simple_rag" and use_ragas and any(m in ANSWER_METRICS for m in ragas_names)
    use_agent = cfg.answerer == "agent"
    settings = _with_run_models(settings, cfg)
    from core.llm.jev import resolve_uses

    jev_cache: dict[str, str] = {}  # jev picks once per run, so compared answers stay consistent
    settings = resolve_uses(settings, [u for u, on in (("eval_answer", generate or use_agent), ("crag", use_agent),
                                                       ("eval_judge", use_ragas)) if on], cache=jev_cache)
    if use_agent and not cfg.crag:
        settings = dataclasses.replace(settings, crag_drop_weak=False, answer_max_attempts=1)
    log = get_logger("eval")

    judge_handler = UsageMetadataCallbackHandler()
    translate_handler = UsageMetadataCallbackHandler()  # the agent's query translation (rewrite / split) calls
    if use_agent and agent_env is None:
        agent_env = _default_agent_env(settings, translate_handler)
    if use_agent:
        agent_env = {**agent_env, "profile_id": profile["id"]}  # the agent's tools search with this profile
        if not cfg.crag:
            agent_env["settings"] = settings  # the turn then runs without corrective RAG
    answer_model, judge_model = settings.llm_eval_answer_model, settings.llm_eval_judge_model
    if generate and chat_llm is None:
        chat_llm = simple_rag.make_use_model("eval_answer", settings)
    if use_ragas and scorer is None:
        from core.ingest.embedder import make_embeddings

        judge_llm = judge_llm or simple_rag.make_use_model("eval_judge", settings, callbacks=[judge_handler])
        emb = embeddings or make_embeddings(settings)
        scorer = (single_call_scorer(judge_llm, emb, ragas_names) if cfg.judge_mode == "single"
                  else ragas_scorer(judge_llm, emb))

    run: dict[str, Any] = {
        "run_id": run_id or new_run_id(), "label": label or default_run_label(cfg.answerer, answer_model if (generate or use_agent) else None), "started_at": _now(), "finished_at": None, "status": "running",
        "config": {"answerer": cfg.answerer, "crag": cfg.crag if use_agent else None, "modes": cfg.modes, "k": k,
                   "fusion_weight": cfg.fusion_weight if cfg.fusion_weight is not None else settings.fusion_weight,
                   "chat_model": answer_model if (generate or use_agent) else None,
                   "chat_backup": settings.llm_eval_answer_backup if (generate or use_agent) else None,
                   "chat_effort": settings.llm_eval_answer_effort if (generate or use_agent) else None,
                   "judge_effort": settings.llm_eval_judge_effort if use_ragas else None,
                   "judge_model": judge_model if use_ragas else None,
                   "judge_mode": cfg.judge_mode if use_ragas else None,
                   "judge_backup": settings.llm_eval_judge_backup if use_ragas else None, "groups": cfg.groups,
                   "ragas_metrics": list(ragas_names) if (use_ragas and ragas_names != METRICS) else None,
                   "profile": profile, "answer_format": answer_format_of(cfg.answerer),
                   "testset": id_of_testset((i.id, i.question) for i in items)},
        "done": 0, "total": 0, "answer_format": answer_format_of(cfg.answerer),
    }
    n = len(items)
    steps = n * (2 if use_ragas else 1)
    run["total"] = steps
    if store and not store.get(run["run_id"]):
        store.create(run)

    lock = threading.Lock()
    state = {"done": 0, "tokens_in": 0, "tokens_out": 0, "cost": 0.0, "stop": None, "answer_model": answer_model}

    def tick() -> None:
        with lock:
            state["done"] += 1
            d = state["done"]
        if store:
            store.progress(run["run_id"], d, steps)
        if on_progress:
            on_progress(d, steps)

    def spent() -> float:
        """Every call priced by the model that made it (registry prices): answers by row, query translation and
        judge calls by the model names their usage handlers saw."""
        return (state["cost"] + _handler_cost(translate_handler, answer_model)
                + _handler_cost(judge_handler, judge_model))

    def check_cap() -> None:
        if max_cost_usd is not None and spent() > max_cost_usd and not state["stop"]:
            state["stop"] = f"cost cap ${max_cost_usd:.2f} exceeded (about ${spent():.3f} spent)"

    def answer_one(item: TestItem) -> dict[str, Any]:
        row: dict[str, Any] = {"question_id": item.id, "question": item.question, "retrieved": [], "answer": None,
                               "metrics": {}, "judge_notes": {}, "ms": 0, "error": None, "_ctx": [],
                               "answer_check": None}
        if use_agent:
            row["tools"] = {"called": [], "expected": None, "over_call": None}
        t0 = time.perf_counter()
        try:
            if state["stop"]:
                raise RuntimeError(f"skipped: {state['stop']}")
            if use_agent:
                ctxs = _answer_with_agent(item, row, run["run_id"], agent_env or {}, state, lock)
            else:
                ctxs = simple_rag.retrieve_contexts(item.question, cfg.modes, k, cfg.fusion_weight, stores, settings)
            row["_ctx"] = [c.text for c in ctxs]
            row["tool_facts"] = row.pop("_facts", [])
            row["retrieved"] = [{"id": c.id, "source": c.source, "location": c.location, "api_key": c.api_key,
                                 "apis_mentioned": c.apis_mentioned, "score": round(c.score, 4)} for c in ctxs]
            if "retrieval" in cfg.groups:
                row["metrics"].update(retrieval_metrics(
                    [{"api_key": c.api_key, "apis_mentioned": c.apis_mentioned, "source": c.source} for c in ctxs],
                    item.expected_apis, item.expected_sources))
            if use_agent and "tools" in cfg.groups and not row["error"]:
                expected = expected_tools_of(item)
                sc = score_tools(row["tools"]["called"], expected)
                row["tools"]["expected"] = expected
                row["tools"]["over_call"] = sc["over_call"] if sc else None
                if sc:
                    row["metrics"].update({m: sc[m] for m in ROW_METRICS})
                row["_tool_score"] = sc
            if generate:
                with use_recorder() as rec:
                    text, usage = simple_rag.generate(item.question, ctxs, chat_llm)
                row["answer"] = text
                row["model"] = rec["calls"][-1][1] if rec["calls"] else answer_model
                cost = _model_cost(row["model"], usage["input"], usage["output"], answer_model)
                with lock:
                    state["tokens_in"] += usage["input"]
                    state["tokens_out"] += usage["output"]
                    state["cost"] += cost
                log.info("answer q=%s tokens=%s", item.id, usage)
        except Exception as exc:  # noqa: BLE001
            row["error"] = f"{type(exc).__name__}: {str(exc)[:200]}"
        row["ms"] = round((time.perf_counter() - t0) * 1000)
        check_cap()
        tick()
        return row

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        rows = [f.result() for f in [submit_in_context(pool, answer_one, it) for it in items]]

    if use_ragas:
        todo = [(i, r) for i, r in enumerate(rows) if not r["error"] and not state["stop"]]
        inputs = [RagasInput(items[i].question, r["answer"], r["_ctx"], items[i].reference or None, r.get("tool_facts", [])) for i, r in todo]
        scores: list[RowScores] = []
        if inputs:
            scores = score_rows(inputs, scorer, ragas_names, on_row=lambda _i: (check_cap(), tick()))
        for (_i, r), sc in zip(todo, scores, strict=True):
            r["metrics"].update(sc.metrics)
            r["judge_notes"] = sc.notes
        for _ in range(n - len(todo)):
            tick()  # rows that could not be scored still count as done
        for r in rows:
            for name in ragas_names:
                r["metrics"].setdefault(name, None)
    for r in rows:
        r.pop("_ctx", None)
        r.pop("_facts", None)
        r["metrics"] = {m: r["metrics"].get(m) for m in [*(GROUPS["retrieval"] if "retrieval" in cfg.groups else ()),
                                                          *(ragas_names if use_ragas else ()),
                                                          *(ROW_METRICS if "tools" in cfg.groups else ())]}
    tool_results = [(r.pop("_tool_score", None), len((r.get("tools") or {}).get("called", [])))
                    for r in rows if not r["error"]]

    ji, jo = _usage_totals(judge_handler)
    ti, to = _usage_totals(translate_handler)
    tokens = {"input": state["tokens_in"] + ti + ji, "output": state["tokens_out"] + to + jo}
    run["rows"] = rows
    run["summary"] = summarize(rows, cfg.groups, spent(), tokens, tool_results, ragas_names)
    run["finished_at"] = _now()
    run["done"], run["total"] = state["done"], steps
    failed_all = all(r["error"] for r in rows)
    run["status"] = "failed" if (state["stop"] or failed_all) else "done"
    run["error"] = state["stop"] or (rows[0]["error"] if failed_all else None)
    if store:
        store.finish(run)
    log.info("run %s %s label=%r cost=$%.4f", run["run_id"], run["status"], run["label"], run["summary"]["cost_usd"])
    return run


def start_run(config: EvalConfig, label: str, *, stores: Stores, store: EvalRunStore, **kw: Any) -> str:
    """Create the run record and run it in a background thread (progress via the store). Returns the run id."""
    pid = ProfileStore().get(config.profile_id)["id"]  # raises ValueError for an unknown profile before a run exists
    config = config.model_copy(update={"profile_id": pid})
    settings = kw.pop("settings", None) or resolve_settings(pid)
    items = kw.get("testset") or load_testset()
    n = len(items)
    if not n:
        raise ValueError("the test set is empty; add questions first")
    run_id = new_run_id()
    store.create({"run_id": run_id, "label": label, "started_at": _now(), "status": "running", "done": 0, "total": n,
                  "config": {**config.model_dump(), "answer_format": answer_format_of(config.answerer),
                             "testset": id_of_testset((i.id, i.question) for i in items)}})

    def work() -> None:
        try:
            with run_context(run_id, "New Run", "console"):
                run_eval(config, label, stores=stores, store=store, run_id=run_id, settings=settings, **kw)
        except Exception as exc:  # noqa: BLE001
            with run_context(run_id, "New Run", "console"):
                get_logger("eval").exception("run %s crashed", run_id)
            store.finish({"run_id": run_id, "status": "failed", "finished_at": _now(), "rows": [], "summary": None,
                          "error": f"{type(exc).__name__}: {str(exc)[:200]}",
                          "config": {**config.model_dump(), "answer_format": answer_format_of(config.answerer),
                                     "testset": id_of_testset((i.id, i.question) for i in items)},
                          "label": label, "started_at": _now()})

    threading.Thread(target=work, daemon=True, name=f"eval-{run_id}").start()
    return run_id
