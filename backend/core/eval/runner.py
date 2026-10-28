"""run_eval(): answer every test question with an answerer, score it (retrieval + RAGAs), store the run."""

import dataclasses
import functools
import json
import threading
import time
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal

from langchain_core.callbacks import UsageMetadataCallbackHandler
from pydantic import BaseModel, Field, field_validator, model_validator

from core.agent.runtime import AgentRuntime, build_runtime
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
from core.ingest.errors import path_safe
from core.llm.policy import use_recorder
from core.llm.registry import BY_ID, JEV, other_than
from core.llm.registry import cost as model_cost
from core.logs import get_logger
from core.logs.run_context import run_context, submit_in_context
from core.privacy import scrub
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




def _handler_cost(handler: UsageMetadataCallbackHandler, fallback: str) -> float:
    """Dollars of the calls a usage handler counted, each model at its own price (keys are the provider's names)."""
    return sum(model_cost(name, u.get("input_tokens", 0), u.get("output_tokens", 0), fallback)
               for name, u in list(handler.usage_metadata.items()))  # a snapshot: workers add models meanwhile


def _usage_totals(handler: UsageMetadataCallbackHandler) -> tuple[int, int]:
    usage = list(handler.usage_metadata.values())
    i = sum(u.get("input_tokens", 0) for u in usage)
    o = sum(u.get("output_tokens", 0) for u in usage)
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


@dataclass(frozen=True)
class AgentCall:
    """How the agent answerer calls `chat()`: the runtime, the turn's settings (None: the turn reads the profile's
    own settings) and the profile its tools search with."""

    runtime: AgentRuntime
    settings: Settings | None
    profile_id: str


def _agent_call(plan: "RunPlan", runtime: AgentRuntime | None, meter: "RunMeter") -> AgentCall:
    """The agent answerer of a run. Without a given `runtime`, the real agent on the `eval_answer` model (and its
    backup) with an in-memory checkpointer (eval sessions stay out of the chat history database); its direct-call
    model (query translation, follow-ups) is counted by the meter's `translate` handler, since the `done` event's
    usage covers only the agent's own calls and the CRAG retry. The turn runs on the run's settings; a given runtime
    (tests) keeps the profile's own settings unless the run turns CRAG off."""
    if runtime is None:
        from langgraph.checkpoint.memory import InMemorySaver

        runtime = build_runtime("eval_answer", plan.settings, checkpointer=InMemorySaver, llm_callbacks=[meter.translate])
        return AgentCall(runtime, plan.settings, plan.profile["id"])
    return AgentCall(runtime, plan.settings if not plan.cfg.crag else None, plan.profile["id"])


def _answer_with_agent(item: TestItem, row: dict[str, Any], run_id: str, call: AgentCall,
                       meter: "RunMeter") -> list[simple_rag.Context]:
    """Ask the agent one question in a fresh session. Fills the row's answer, tool calls and error; returns the
    chunks the agent retrieved (full text from the keyword store when it has them, else the event snippet)."""
    from core.agent.chat import chat

    parts: list[str] = []
    sources: list[Any] = []
    facts: list[str] = []
    calls: dict[str, Any] = {}
    usage = None
    model = None
    stream = chat(f"eval-{run_id}-{item.id}", item.question, None, runtime=call.runtime, settings=call.settings,
                  profile_id=call.profile_id)
    for ev in stream:
        meter.check_cap()  # a stop (cap or cancel) ends this turn at its next event instead of after the whole turn
        if meter.stopped:
            row["error"] = f"skipped: {meter.stopped}"
            stream.close()
            break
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
            row["error"] = path_safe(scrub(f"{ev.data.code}: {ev.data.message}"))[:200]
        elif ev.type == "done":
            usage = ev.data.usage
            model = ev.data.model
            check = ev.data.answer_check
            row["answer_check"] = ({"status": check.status, "attempts": check.attempts, "reasons": list(check.reasons)}
                                   if check else None)
    row["answer"] = "".join(parts).strip()
    row["model"] = model
    for part in (usage.by_model or []) if usage else []:  # each model's tokens at its own price (unknown: the answerer's)
        meter.add(part.model or model, part.input_tokens, part.output_tokens)
    keyword = call.runtime.keyword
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


@dataclass(frozen=True)
class RunPlan:
    """One run's configuration, resolved once: the settings it runs on (profile, run models, jev picks, CRAG off),
    the profile record, the test items, and what the run does."""

    cfg: EvalConfig
    settings: Settings
    profile: dict[str, Any]
    items: list[TestItem]
    k: int
    ragas_names: tuple[str, ...]
    generate: bool  # simple RAG writes an answer (only the RAGAs answer metrics read one)
    use_agent: bool
    use_ragas: bool

    @property
    def answers(self) -> bool:
        """An answer model runs (simple RAG generating, or the agent)."""
        return self.generate or self.use_agent

    @property
    def steps(self) -> int:
        """Progress steps: one per question, and one more per question when RAGAs scores it."""
        return len(self.items) * (2 if self.use_ragas else 1)

    def metric_names(self) -> list[str]:
        """The row metrics of the chosen groups, in stored order."""
        groups = self.cfg.groups
        return [*(GROUPS["retrieval"] if "retrieval" in groups else ()), *(self.ragas_names if self.use_ragas else ()),
                *(ROW_METRICS if "tools" in groups else ())]

    def config_record(self) -> dict[str, Any]:
        """The run's stored `config`; a model, effort or mode of a part the run does not use is None."""
        cfg, s, answers, ragas = self.cfg, self.settings, self.answers, self.use_ragas
        return {"answerer": cfg.answerer, "crag": cfg.crag if self.use_agent else None, "modes": cfg.modes, "k": self.k,
                "fusion_weight": cfg.fusion_weight if cfg.fusion_weight is not None else s.fusion_weight,
                "chat_model": s.llm_eval_answer_model if answers else None,
                "chat_backup": s.llm_eval_answer_backup if answers else None,
                "chat_effort": s.llm_eval_answer_effort if answers else None,
                "judge_effort": s.llm_eval_judge_effort if ragas else None,
                "judge_model": s.llm_eval_judge_model if ragas else None,
                "judge_mode": cfg.judge_mode if ragas else None,
                "judge_backup": s.llm_eval_judge_backup if ragas else None, "groups": cfg.groups,
                "ragas_metrics": list(self.ragas_names) if (ragas and self.ragas_names != METRICS) else None,
                "profile": self.profile, "answer_format": answer_format_of(cfg.answerer),
                "testset": id_of_testset((i.id, i.question) for i in self.items)}


def plan_run(config: EvalConfig | dict[str, Any], settings: Settings | None = None,
             testset: list[TestItem] | None = None) -> RunPlan:
    """Resolve a run's configuration: the profile (its settings unless `settings` is given; a chosen profile is laid
    over given settings), the run's models, jev picks (once per run, so compared answers stay consistent) and, for
    the agent without CRAG, corrective RAG off. Raises ValueError for an empty test set."""
    cfg = config if isinstance(config, EvalConfig) else EvalConfig.model_validate(config)
    profile = _profile_record(cfg.profile_id, settings)
    settings = resolve_settings(profile["id"]) if settings is None else (
        overlay(settings, profile["values"]) if cfg.profile_id else settings)
    items = testset if testset is not None else load_testset()
    if not items:
        raise ValueError("the test set is empty; add questions first")
    use_ragas = "ragas" in cfg.groups
    ragas_names = tuple(cfg.ragas_metrics) if (use_ragas and cfg.ragas_metrics) else METRICS
    # an answer is only needed for the RAGAs answer metrics (context precision and recall do not use it)
    generate = cfg.answerer == "simple_rag" and use_ragas and any(m in ANSWER_METRICS for m in ragas_names)
    use_agent = cfg.answerer == "agent"
    settings = _with_run_models(settings, cfg)
    from core.llm.jev import resolve_uses

    settings = resolve_uses(settings, [u for u, on in (("eval_answer", generate or use_agent), ("crag", use_agent),
                                                       ("eval_judge", use_ragas)) if on], cache={})
    if use_agent and not cfg.crag:
        settings = dataclasses.replace(settings, crag_drop_weak=False, answer_max_attempts=1)
    return RunPlan(cfg=cfg, settings=settings, profile=profile, items=items, k=cfg.k or settings.retrieval_k,
                   ragas_names=ragas_names, generate=generate, use_agent=use_agent, use_ragas=use_ragas)


CANCELLED = "cancelled by the user"

_ACTIVE: dict[str, "RunMeter | None"] = {}  # run id -> its meter (None until the run builds one); guarded by _ACTIVE_LOCK
_CANCEL_EARLY: set[str] = set()
_ACTIVE_LOCK = threading.Lock()


class RunLimitError(RuntimeError):
    """Too many runs are active at once."""


def active_run_ids() -> list[str]:
    with _ACTIVE_LOCK:
        return list(_ACTIVE)


def cancel_run(run_id: str) -> bool:
    """Ask an active run to stop; False when no such run is active in this process."""
    with _ACTIVE_LOCK:
        if run_id not in _ACTIVE:
            return False
        meter = _ACTIVE[run_id]
        if meter is None:
            _CANCEL_EARLY.add(run_id)
    if meter is not None:
        meter.cancel()
    return True


def reserve_run(run_id: str, limit: int | None = None) -> None:
    """Make the run active (counts against `limit`, cancellable); raises RunLimitError when `limit` runs are active."""
    with _ACTIVE_LOCK:
        if limit is not None and len(_ACTIVE) >= max(1, limit):
            raise RunLimitError(f"{len(_ACTIVE)} eval runs are already running (limit {max(1, limit)}); cancel one or wait")
        _ACTIVE[run_id] = None


def _register_meter(run_id: str, meter: "RunMeter") -> None:
    """Hand a reserved run its meter (a run nobody reserved is not cancellable)."""
    with _ACTIVE_LOCK:
        if run_id not in _ACTIVE:
            return
        _ACTIVE[run_id] = meter
        early = run_id in _CANCEL_EARLY
    if early:
        meter.cancel()


def _release(run_id: str) -> None:
    with _ACTIVE_LOCK:
        _ACTIVE.pop(run_id, None)
        _CANCEL_EARLY.discard(run_id)


class RunMeter:
    """Progress and spend of one run; safe across the threads that answer rows in parallel. Answers are priced as
    they come (`add`); query translation and judge calls by the model names their usage handlers saw (`translate`,
    `judge`). `check_cap` stops the run (`stopped` says why) once the spend passes `max_cost_usd`, `cancel` stops it on request; `tick` counts one
    step and reports (done, steps)."""

    def __init__(self, steps: int, answer_model: str, judge_model: str, max_cost_usd: float | None = None,
                 report: Callable[[int, int], None] | None = None) -> None:
        self.steps, self.answer_model, self.judge_model = steps, answer_model, judge_model
        self.max_cost_usd, self._report = max_cost_usd, report
        self.translate = UsageMetadataCallbackHandler()  # the agent's query translation (rewrite / split) calls
        self.judge = UsageMetadataCallbackHandler()
        self.done = 0
        self.tokens_in = 0
        self.tokens_out = 0
        self.cost = 0.0
        self.stopped: str | None = None
        self._lock = threading.Lock()

    def add(self, model: str | None, tokens_in: int, tokens_out: int) -> None:
        """Count one answer's tokens, priced by the model that wrote it (unknown: the run's answer model)."""
        cost = model_cost(model, tokens_in, tokens_out, self.answer_model)
        with self._lock:
            self.tokens_in += tokens_in
            self.tokens_out += tokens_out
            self.cost += cost

    def spent(self) -> float:
        """Every call priced by the model that made it (registry prices): answers by row, query translation and
        judge calls by the model names their usage handlers saw."""
        return self.cost + _handler_cost(self.translate, self.answer_model) + _handler_cost(self.judge, self.judge_model)

    def check_cap(self) -> None:
        if self.max_cost_usd is not None and self.spent() > self.max_cost_usd and not self.stopped:
            self.stopped = f"cost cap ${self.max_cost_usd:.2f} exceeded (about ${self.spent():.3f} spent)"

    def cancel(self) -> None:
        """Stop the run like the cost cap does: rows not started are skipped, answering turns end at their next
        event, and no more judge calls are made."""
        with self._lock:
            self.stopped = self.stopped or CANCELLED

    def tick(self) -> None:
        with self._lock:
            self.done += 1
            done = self.done
        if self._report:
            self._report(done, self.steps)

    def tokens(self) -> dict[str, int]:
        ji, jo = _usage_totals(self.judge)
        ti, to = _usage_totals(self.translate)
        return {"input": self.tokens_in + ti + ji, "output": self.tokens_out + to + jo}


def _answer_row(item: TestItem, plan: RunPlan, stores: Stores, chat_llm: Any, agent: AgentCall | None,
                meter: RunMeter, run_id: str) -> dict[str, Any]:
    """One test question: its contexts (what the agent retrieved, or a simple-RAG retrieval), retrieval and tool
    metrics, and the simple-RAG answer when the run needs one. A failure becomes the row's `error`; after the cost
    cap stopped the run, the row is skipped. Each row then checks the cap and counts one step."""
    cfg = plan.cfg
    row: dict[str, Any] = {"question_id": item.id, "question": item.question, "retrieved": [], "answer": None,
                           "metrics": {}, "judge_notes": {}, "ms": 0, "error": None, "_ctx": [], "answer_check": None}
    if plan.use_agent:
        row["tools"] = {"called": [], "expected": None, "over_call": None}
    t0 = time.perf_counter()
    try:
        if meter.stopped:
            raise RuntimeError(f"skipped: {meter.stopped}")
        if agent is not None:
            ctxs = _answer_with_agent(item, row, run_id, agent, meter)
        else:
            ctxs = simple_rag.retrieve_contexts(item.question, cfg.modes, plan.k, cfg.fusion_weight, stores, plan.settings)
        row["_ctx"] = [c.text for c in ctxs]
        row["tool_facts"] = row.pop("_facts", [])
        row["retrieved"] = [{"id": c.id, "source": c.source, "location": c.location, "api_key": c.api_key,
                             "apis_mentioned": c.apis_mentioned, "score": round(c.score, 4)} for c in ctxs]
        if "retrieval" in cfg.groups:
            row["metrics"].update(retrieval_metrics(
                [{"api_key": c.api_key, "apis_mentioned": c.apis_mentioned, "source": c.source} for c in ctxs],
                item.expected_apis, item.expected_sources))
        if plan.use_agent and "tools" in cfg.groups and not row["error"]:
            expected = expected_tools_of(item)
            sc = score_tools(row["tools"]["called"], expected)
            row["tools"]["expected"] = expected
            row["tools"]["over_call"] = sc["over_call"] if sc else None
            if sc:
                row["metrics"].update({m: sc[m] for m in ROW_METRICS})
            row["_tool_score"] = sc
        if plan.generate:
            with use_recorder() as rec:
                text, usage = simple_rag.generate(item.question, ctxs, chat_llm)
            row["answer"] = text
            row["model"] = rec["calls"][-1][1] if rec["calls"] else meter.answer_model
            meter.add(row["model"], usage["input"], usage["output"])
            get_logger("eval").info("answer q=%s tokens=%s", item.id, usage)
    except Exception as exc:  # noqa: BLE001
        row["error"] = path_safe(scrub(f"{type(exc).__name__}: {str(exc)[:200]}"))
    row["ms"] = round((time.perf_counter() - t0) * 1000)
    try:
        meter.check_cap()
    except Exception:  # noqa: BLE001  a failed cost estimate must not crash the run
        get_logger("eval").exception("cost cap check failed run=%s", run_id)
    meter.tick()
    return row


def _score_ragas(rows: list[dict[str, Any]], plan: RunPlan, scorer: Scorer, meter: RunMeter) -> str | None:
    """RAGAs metrics and judge notes of every row that has no error (none once the cost cap stopped the run); every
    row counts one more step, scored or not, and an unscored metric is None. Returns why the judge scored nothing."""
    meter.check_cap()
    todo = [(i, r) for i, r in enumerate(rows) if not r["error"] and not meter.stopped]
    inputs = [RagasInput(plan.items[i].question, r["answer"], r["_ctx"], plan.items[i].reference or None,
                         r.get("tool_facts", [])) for i, r in todo]
    scores: list[RowScores] = []
    if inputs:
        def stop() -> bool:
            meter.check_cap()
            return bool(meter.stopped)

        scores = score_rows(inputs, scorer, plan.ragas_names, on_row=lambda _i: (meter.check_cap(), meter.tick()),
                            should_stop=stop)
    for (_i, r), sc in zip(todo, scores, strict=True):
        r["metrics"].update(sc.metrics)
        r["judge_notes"] = sc.notes
    for _ in range(len(rows) - len(todo)):
        meter.tick()  # rows that could not be scored still count as done
    for r in rows:
        for name in plan.ragas_names:
            r["metrics"].setdefault(name, None)
    return _judge_failure([r for _i, r in todo], plan.ragas_names)


def _judge_failure(scored: list[dict[str, Any]], names: tuple[str, ...]) -> str | None:
    """Why the judge scored nothing, when every row it was asked about hit a judge error and no metric got a value
    (a wrong judge key, an unreachable judge model); None when anything was scored or nothing was asked."""
    if not scored or any(r["metrics"].get(n) is not None for r in scored for n in names):
        return None
    notes = [next((v for v in r["judge_notes"].values() if v and v.startswith("failed:")), None) for r in scored]
    if all(notes):
        return path_safe(scrub(f"every judge call failed ({notes[0][len('failed:'):].strip()})"))
    return None


def _finish_rows(rows: list[dict[str, Any]], plan: RunPlan) -> list[tuple[dict[str, Any] | None, int]]:
    """Drop the rows' working fields, keep the chosen metrics in stored order; returns the tool scores (and call
    counts) of the rows without an error, for the tools summary."""
    names = plan.metric_names()
    for r in rows:
        r.pop("_ctx", None)
        r.pop("_facts", None)
        r["metrics"] = {m: r["metrics"].get(m) for m in names}
    return [(r.pop("_tool_score", None), len((r.get("tools") or {}).get("called", []))) for r in rows if not r["error"]]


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
    runtime: AgentRuntime | None = None,
) -> dict[str, Any]:
    """Run the test set and return the run dict (also saved to `store` when given). Rows that fail carry an
    `error`; the run is `failed` only when the cost cap or a cancel stopped it, nothing could be run at all, or the judge
    failed on every scored row. `runtime` replaces
    the agent answerer's runtime (tests)."""
    plan = plan_run(config, settings, testset)
    cfg, settings = plan.cfg, plan.settings
    run_id = run_id or new_run_id()

    def report(done: int, steps: int) -> None:
        if store:
            store.progress(run_id, done, steps)
        if on_progress:
            on_progress(done, steps)

    meter = RunMeter(plan.steps, settings.llm_eval_answer_model, settings.llm_eval_judge_model, max_cost_usd, report)
    _register_meter(run_id, meter)
    agent = _agent_call(plan, runtime, meter) if plan.use_agent else None
    if plan.generate and chat_llm is None:
        chat_llm = simple_rag.make_use_model("eval_answer", settings)
    if plan.use_ragas and scorer is None:
        from core.ingest.embedder import make_embeddings

        judge_llm = judge_llm or simple_rag.make_use_model("eval_judge", settings, callbacks=[meter.judge])
        emb = embeddings or make_embeddings(settings)
        scorer = (single_call_scorer(judge_llm, emb, plan.ragas_names) if cfg.judge_mode == "single"
                  else ragas_scorer(judge_llm, emb))

    config_record = plan.config_record()
    run: dict[str, Any] = {
        "run_id": run_id, "label": label or default_run_label(cfg.answerer, config_record["chat_model"]),
        "started_at": _now(), "finished_at": None, "status": "running", "config": config_record,
        "done": 0, "total": plan.steps, "answer_format": answer_format_of(cfg.answerer),
    }
    if store and not store.get(run_id):
        store.create(run)

    answer = functools.partial(_answer_row, plan=plan, stores=stores, chat_llm=chat_llm, agent=agent, meter=meter,
                               run_id=run_id)
    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        rows = [f.result() for f in [submit_in_context(pool, answer, it) for it in plan.items]]
    judge_failed = _score_ragas(rows, plan, scorer, meter) if plan.use_ragas else None
    tool_results = _finish_rows(rows, plan)

    run["rows"] = rows
    run["summary"] = summarize(rows, cfg.groups, meter.spent(), meter.tokens(), tool_results, plan.ragas_names)
    run["finished_at"] = _now()
    run["done"], run["total"] = meter.done, plan.steps
    failed_all = all(r["error"] for r in rows)
    run["status"] = "failed" if (meter.stopped or failed_all or judge_failed) else "done"
    run["error"] = meter.stopped or (rows[0]["error"] if failed_all else judge_failed)
    if store:
        store.finish(run)
    get_logger("eval").info("run %s %s label=%r cost=$%.4f", run["run_id"], run["status"], run["label"],
                            run["summary"]["cost_usd"])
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
    reserve_run(run_id, get_settings().eval_max_concurrent_runs)
    try:
        store.create({"run_id": run_id, "label": label, "started_at": _now(), "status": "running", "done": 0, "total": n,
                      "config": {**config.model_dump(), "answer_format": answer_format_of(config.answerer),
                                 "testset": id_of_testset((i.id, i.question) for i in items)}})
    except Exception:
        _release(run_id)
        raise

    def work() -> None:
        try:
            with run_context(run_id, "New Run", "console"):
                run_eval(config, label, stores=stores, store=store, run_id=run_id, settings=settings, **kw)
        except Exception as exc:  # noqa: BLE001
            with run_context(run_id, "New Run", "console"):
                get_logger("eval").exception("run %s crashed", run_id)
            store.finish({"run_id": run_id, "status": "failed", "finished_at": _now(), "rows": [], "summary": None,
                          "error": path_safe(scrub(f"{type(exc).__name__}: {str(exc)[:200]}")),
                          "config": {**config.model_dump(), "answer_format": answer_format_of(config.answerer),
                                     "testset": id_of_testset((i.id, i.question) for i in items)},
                          "label": label, "started_at": _now()})
        finally:
            _release(run_id)

    threading.Thread(target=work, daemon=True, name=f"eval-{run_id}").start()
    return run_id
