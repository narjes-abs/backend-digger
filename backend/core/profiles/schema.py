"""The tunable settings, grouped by pipeline step. One list drives the form, the validation and the overlay.

Each setting maps to one field of `core.config.Settings` (or, for the enabled modes, to `retrieval_modes`).
`reindex=True` marks settings that change what is stored in the index: a profile that differs from the index
in one of them needs a re-index before search results mean anything.
"""

import math
from dataclasses import replace
from typing import Any

from core.config import Settings
from core.llm.registry import (
    JEV,
    JEV_LABEL,
    MODELS,
    USES,
    option_label,
    other_than,
    setting_keys,
)

CURRENT_SLICE = "S6"  # everything here is real, nothing is locked

MODE_KEYS = {"semantic": "mode_semantic", "keyword": "mode_keyword", "hybrid": "mode_hybrid"}
EFFORTS = [("", "Model default"), ("low", "Low"), ("medium", "Medium"), ("high", "High")]
BACKUP_OPTIONS = [{"value": m.id, "label": option_label(m)} for m in MODELS]  # jev is not allowed as a backup
MODEL_OPTIONS = [*BACKUP_OPTIONS, {"value": JEV, "label": JEV_LABEL}]  # jev: a picker LLM chooses per use


def _s(key: str, label: str, type_: str, field: str | None, slice_: str, **kw: Any) -> dict[str, Any]:
    return {"key": key, "label": label, "type": type_, "field": field or key, "slice": slice_, **kw}


def _llm_settings(use: str) -> list[dict[str, Any]]:
    """Model, backup and reasoning effort of one LLM use (setting keys: core.llm.registry.setting_keys)."""
    model, backup, effort = setting_keys(use)
    return [
        _s(model, "Model", "select", None, "S3", group=use, options=MODEL_OPTIONS,
           help="The model that does this job. Prices are per 1M input / output tokens."),
        _s(backup, "Backup model", "select", None, "S3", group=use, options=BACKUP_OPTIONS,
           help="Used only when the main model's provider fails (down, timeout, rate limit)."),
        _s(effort, "Reasoning effort", "select", None, "S3", group=use,
           options=[{"value": v, "label": lab} for v, lab in EFFORTS], help="Lower is faster and cheaper."),
    ]


STEPS: list[dict[str, Any]] = [
    {"id": "chunking", "label": "Chunking", "slice": "S1",
     "description": "How documents are cut into pieces before they are embedded. Changing these needs a re-index.",
     "settings": [
         _s("chunk_size", "Chunk size", "number", None, "S1", min=100, max=4000, step=50, unit="characters", reindex=True,
            help="Longest chunk. Bigger chunks keep more context, smaller ones match more precisely."),
         _s("chunk_overlap", "Chunk overlap", "number", None, "S1", min=0, max=1000, step=10, unit="characters", reindex=True,
            help="Characters shared by neighbouring chunks. Must be smaller than the chunk size."),
         _s("min_chunk_chars", "Minimum chunk length", "number", None, "S1", min=0, max=500, step=5, unit="characters", reindex=True,
            help="Shorter chunks are junk and are not indexed."),
     ]},
    {"id": "embedding", "label": "Embedding", "slice": "S1",
     "description": "The model that turns chunks into vectors, and how fast they are sent.",
     "settings": [
         _s("embedding_model", "Embedding model", "text", None, "S1", reindex=True,
            help="Model id on the provider. Vectors of different models cannot be mixed: re-index after a change."),
         _s("embed_batch_size", "Batch size", "number", None, "S1", min=1, max=256, step=1, help="Chunks per embedding request."),
         _s("embed_max_workers", "Max parallel requests", "number", None, "S1", min=1, max=16, step=1,
            help="Embedding requests sent at the same time."),
     ]},
    {"id": "retrieval", "label": "Retrieval", "slice": "S2",
     "description": "How the knowledge base is searched. Used by search, the agent and evaluation runs.",
     "settings": [
         _s("mode_semantic", "Semantic search on", "toggle", None, "S2", help="Search by meaning (vectors)."),
         _s("mode_keyword", "Keyword search on", "toggle", None, "S2", help="Search by words (BM25)."),
         _s("mode_hybrid", "Hybrid search on", "toggle", None, "S2", help="Fuse both lists (needs semantic and keyword)."),
         _s("retrieval_default_mode", "Default mode", "select", None, "S2",
            options=[{"value": m, "label": m} for m in MODE_KEYS], help="Used when a request names no mode. Must be switched on."),
         _s("retrieval_k", "Results (top-k)", "number", None, "S2", min=1, max=50, step=1, help="How many chunks come back."),
         _s("fusion_weight", "Fusion weight", "range", None, "S2", min=0, max=1, step=0.05,
            help="Hybrid: share of the semantic list (keyword gets the rest)."),
         _s("min_similarity", "Minimum similarity", "range", None, "S2", min=0, max=1, step=0.05,
            help="Semantic matches with a cosine below this are weak and ignored by hybrid."),
     ]},
    {"id": "generation", "label": "LLM", "slice": "S3",
     "description": "Which model does each job, its backup if the provider fails, and how hard it thinks.",
     "group_selector": {"label": "Use for", "options": [{"value": u.key, "label": u.label} for u in USES if u.area != "eval"]},
     "settings": [*(s for u in USES if u.area != "eval" for s in _llm_settings(u.key)),  # evaluation models are chosen per run
                  _s("llm_backup_cooldown_s", "Backup cooldown (seconds)", "number", None, "S3", min=0, max=600, step=10,
                     help="After the main model fails, use the backup straight away for this long. "
                          "0 = always try the main first.")]},
    {"id": "agent", "label": "Agent", "slice": "S3",
     "description": "How the chat agent uses its tools.",
     "settings": [
         _s("agent_max_tool_calls", "Max tool calls in the one tool round", "number", None, "S3", min=1, max=12, step=1,
            help="The agent names its tools in one reply and they run in parallel; extra calls are dropped. "
                 "Then it answers from all results and cannot search again."),
     ]},
    {"id": "answer_check", "label": "Corrective RAG", "slice": "S3",
     "description": "Drop weak results, check the answer against the results and retry when it fails.",
     "settings": [
         _s("answer_check_enabled", "Check answers", "toggle", None, "S3",
            help="Check every answer against the found results (unknown APIs, file names, weak results)."),
         _s("answer_max_attempts", "Max attempts", "number", None, "S3", min=1, max=3, step=1,
            help="Answer attempts per question, the first included. 1 = check only, no retry."),
         _s("answer_time_budget_s", "Time budget", "number", None, "S3", min=5, max=60, step=1, unit="seconds",
            help="No retry starts once the answer has taken this long minus about 10 seconds; a retry stops at this limit."),
         _s("answer_retry_strategy", "Retry strategy", "select", None, "S3",
            options=[{"value": "auto", "label": "Auto (by what failed)"}, {"value": "research", "label": "Search again"},
                     {"value": "rewrite", "label": "Rewrite from the same results"}],
            help="Auto searches again when the results were weak, else rewrites from the same results."),
         _s("answer_on_fail", "When still failing", "select", None, "S3",
            options=[{"value": "partial", "label": "Partial answer"}, {"value": "unsure", "label": "Say it is unsure"}],
            help="Partial keeps only the confirmed items; unsure says no answer could be confirmed."),
         _s("feedback_enabled", "Feedback buttons", "toggle", None, "S3",
            help="Show thumbs up / down under each answer."),
         _s("crag_drop_weak", "Drop weak results before writing", "toggle", None, "S3",
            help="Search results below the minimum similarity are not shown to the model (the map still lists what was found)."),
         _s("crag_retry_k_multiplier", "Retry search size (x top-k)", "number", None, "S3", min=1, max=4, step=1,
            help="The retry's extra search asks for this many times the top-k results."),
         _s("crag_exact_path_keyword", "Keyword search for exact paths on retry", "toggle", None, "S3",
            help="When the question names an exact endpoint, the retry searches by keyword instead of hybrid."),
     ]},
    {"id": "guards", "label": "Guards", "slice": "S5",
     "description": "Checks on the question before it reaches the agent.",
     "settings": [
         _s("max_question_chars", "Max question length", "number", None, "S5", min=50, max=10000, step=50, unit="characters",
            help="Longer questions are refused."),
     ]},
]

ALL: dict[str, dict[str, Any]] = {s["key"]: s for step in STEPS for s in step["settings"]}
REINDEX_KEYS = tuple(k for k, s in ALL.items() if s.get("reindex"))


def settings_to_values(settings: Settings) -> dict[str, Any]:
    """The values of the env settings, one per schema key (this is what the 'default' profile holds)."""
    out: dict[str, Any] = {}
    for key, s in ALL.items():
        if key in MODE_KEYS.values():
            continue
        v = getattr(settings, s["field"])
        out[key] = float(v) if s["type"] == "range" else v
    for m, key in MODE_KEYS.items():
        out[key] = m in settings.retrieval_modes
    return out


def schema(settings: Settings) -> dict[str, Any]:
    """Schema for the form: steps with settings, each with its default (= the env value)."""
    defaults = settings_to_values(settings)
    steps = []
    for step in STEPS:
        items = []
        for s in step["settings"]:
            item = {k: v for k, v in s.items() if k not in ("field",)}
            item["default"] = defaults[s["key"]]
            item["reindex"] = bool(s.get("reindex"))
            items.append(item)
        steps.append({**{k: v for k, v in step.items() if k != "settings"}, "settings": items})
    return {"current_slice": CURRENT_SLICE, "steps": steps}


def validate_values(values: dict[str, Any], base: dict[str, Any]) -> dict[str, Any]:
    """Full, checked values: `base` (defaults) overlaid with `values`. Raises ValueError with a readable message."""
    unknown = [k for k in values if k not in ALL]
    if unknown:
        raise ValueError(f"unknown setting(s): {', '.join(sorted(unknown))}")
    out = dict(base)
    for key, raw in values.items():
        s = ALL[key]
        t = s["type"]
        if t == "toggle":
            if not isinstance(raw, bool):
                raise ValueError(f"{s['label']}: must be on or off")
            out[key] = raw
        elif t in ("number", "range"):
            if isinstance(raw, bool) or not isinstance(raw, (int, float)) or not math.isfinite(raw):
                raise ValueError(f"{s['label']}: enter a number")
            v: float | int = float(raw) if t == "range" else int(raw)
            if t == "number" and v != raw:
                raise ValueError(f"{s['label']}: must be a whole number")
            if "min" in s and v < s["min"]:
                raise ValueError(f"{s['label']}: minimum is {s['min']}")
            if "max" in s and v > s["max"]:
                raise ValueError(f"{s['label']}: maximum is {s['max']}")
            out[key] = v
        else:
            if not isinstance(raw, str):
                raise ValueError(f"{s['label']}: must be text")
            raw = raw.strip()
            if t == "select" and raw not in {o["value"] for o in s["options"]}:
                raise ValueError(f"{s['label']}: pick one of {', '.join(o['value'] or 'default' for o in s['options'])}")
            out[key] = raw
    if out["chunk_overlap"] >= out["chunk_size"]:
        raise ValueError("Chunk overlap must be smaller than the chunk size")
    on = [m for m, key in MODE_KEYS.items() if out[key]]
    if not on:
        raise ValueError("Switch on at least one retrieval mode")
    if out["mode_hybrid"] and not (out["mode_semantic"] and out["mode_keyword"]):
        raise ValueError("Hybrid search needs both semantic and keyword search switched on")
    if out["retrieval_default_mode"] not in on:
        raise ValueError(f"The default mode ({out['retrieval_default_mode']}) must be switched on")
    for u in USES:  # only the uses this change touches: an older stored pair is not re-judged on an unrelated edit
        model, backup, _effort = setting_keys(u.key)
        if (model in values or backup in values) and out.get(model) and out.get(model) == out.get(backup):
            raise ValueError(f"{u.label}: the backup model must differ from the model")
    return out


def fill_backups(values: dict[str, Any], stored: dict[str, Any]) -> dict[str, Any]:
    """Values of an older stored profile: a backup it never stored that equals its model is replaced by another model."""
    out = dict(values)
    for u in USES:
        model, backup, _effort = setting_keys(u.key)
        if backup not in stored and out.get(model) and out.get(model) == out.get(backup):
            out[backup] = other_than(out[model])
    return out


def overlay(settings: Settings, values: dict[str, Any]) -> Settings:
    """`settings` with the profile's values applied."""
    changes: dict[str, Any] = {}
    for key, s in ALL.items():
        if key in MODE_KEYS.values() or key not in values:
            continue
        changes[s["field"]] = values[key]
    if all(k in values for k in MODE_KEYS.values()):
        changes["retrieval_modes"] = tuple(m for m, key in MODE_KEYS.items() if values[key])
    return replace(settings, **changes)
