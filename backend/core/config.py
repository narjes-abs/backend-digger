"""Settings read from the environment (backend/.env). No values in code except safe defaults."""

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

from core.llm.registry import JEV, USE_BY_KEY, other_than

BACKEND_DIR = Path(__file__).resolve().parent.parent
REPO_DIR = BACKEND_DIR.parent

load_dotenv(BACKEND_DIR / ".env")


@dataclass(frozen=True)
class Settings:
    openrouter_api_key: str
    openrouter_base_url: str
    chat_model: str
    embedding_model: str
    data_dir: Path
    db_dir: Path
    logs_dir: Path
    failed_dir: Path
    raw_dir: Path
    chunk_size: int
    chunk_overlap: int
    min_chunk_chars: int
    embed_batch_size: int
    embed_max_workers: int
    request_timeout: float
    force_ipv4: bool
    ingest_file_workers: int = 1  # files ingested at once; embedding calls stay capped by embed_max_workers
    retrieval_modes: tuple[str, ...] = ("semantic", "keyword", "hybrid")
    retrieval_default_mode: str = "hybrid"
    retrieval_k: int = 8
    fusion_weight: float = 0.5  # semantic share in hybrid (keyword gets 1 - this)
    min_similarity: float = 0.30  # semantic cosine below this = weak match
    max_question_chars: int = 2000  # longest accepted chat question (input guard)
    agent_reasoning_effort: str = "low"  # reasoning effort of the user chat (use `chat`); "" = model default
    # LLM uses (core/llm/registry.py): model, backup (used only when the main model's provider fails), reasoning effort.
    # The user chat's model and effort are `chat_model` / `agent_reasoning_effort` above. Prices come from the registry.
    llm_chat_backup: str = "anthropic/claude-haiku-5.5"
    llm_crag_model: str = "anthropic/claude-haiku-5.5"
    llm_crag_backup: str = "openai/gpt-5-mini"
    llm_crag_effort: str = "low"
    llm_eval_answer_model: str = "openai/gpt-5-mini"
    llm_eval_answer_backup: str = "anthropic/claude-haiku-5.5"
    llm_eval_answer_effort: str = "low"
    llm_eval_judge_model: str = "google/gemini-2.5-flash"
    llm_eval_judge_backup: str = "openai/gpt-5-mini"
    llm_eval_judge_effort: str = "low"
    llm_assistant_model: str = "openai/gpt-5-mini"
    llm_assistant_backup: str = "google/gemini-2.5-flash"
    llm_assistant_effort: str = "low"
    llm_backup_cooldown_s: int = 60  # after a main model's provider fails, its use goes to the backup first this long
    agent_max_tool_calls: int = 4  # tool calls the chat agent may request in its one tool round (the dev assistant: per answer)
    answer_check_enabled: bool = True  # check the structured answer against the results (and retry once)
    answer_max_attempts: int = 2  # answer attempts per turn, first one included (1 = no retry)
    answer_time_budget_s: int = 30  # no retry once a turn has run this long minus ~10 s (one retry); a retry stops here
    answer_retry_strategy: str = "auto"  # auto (by failure phase) | research (search again) | rewrite (same results)
    answer_on_fail: str = "partial"  # still failing: partial (keep confirmed items) | unsure (no items)
    crag_drop_weak: bool = True  # corrective RAG: weak search hits never reach the model's text (events keep them)
    crag_retry_k_multiplier: int = 2  # the answer check's extra search asks for retrieval_k x this
    crag_exact_path_keyword: bool = True  # the extra search uses keyword mode when the question names an exact endpoint
    feedback_enabled: bool = True  # show thumbs buttons under answers (AnswerData.feedback)
    max_upload_mb: int = 20  # largest accepted file in POST /ingest/upload
    eval_max_cost_usd: float | None = 2.0  # cost cap of an eval run that does not set one (EVAL_MAX_COST_USD=none: no cap)
    eval_max_concurrent_runs: int = 2  # eval runs active at once (POST /eval/runs answers 409 beyond it)
    stale_days: int = 7  # a document or source not indexed for this long is stale
    clerk_secret_key: str = ""  # CLERK_SECRET_KEY: verifies session tokens; empty = every protected route answers 401
    allowed_origins: tuple[str, ...] = ("http://localhost:5173",)  # CORS_ORIGINS: frontend origins (also Clerk's authorized parties)


def _optional_float(raw: str | None, default: float | None) -> float | None:
    """A number, or None for "", "none" or "off" (no limit); the default when unset."""
    if raw is None:
        return default
    return None if raw.strip().lower() in ("", "none", "off") else float(raw)


def get_settings() -> Settings:
    data_dir = Path(os.getenv("DATA_DIR", REPO_DIR / "data"))
    return Settings(
        clerk_secret_key=os.getenv("CLERK_SECRET_KEY", "").strip(),
        allowed_origins=tuple(o.strip().rstrip("/") for o in os.getenv("CORS_ORIGINS", "http://localhost:5173").split(",") if o.strip()),
        openrouter_api_key=os.getenv("OPENROUTER_API_KEY", ""),
        openrouter_base_url=os.getenv("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1"),
        chat_model=os.getenv("CHAT_MODEL") or USE_BY_KEY["chat"].model,
        embedding_model=os.getenv("EMBEDDING_MODEL", ""),
        data_dir=data_dir,
        db_dir=Path(os.getenv("DB_DIR", data_dir / "db")),
        logs_dir=Path(os.getenv("LOGS_DIR", data_dir / "logs")),
        failed_dir=Path(os.getenv("FAILED_DIR", data_dir / "failed")),
        raw_dir=Path(os.getenv("RAW_DIR", data_dir / "raw")),
        chunk_size=int(os.getenv("CHUNK_SIZE", "800")),
        chunk_overlap=int(os.getenv("CHUNK_OVERLAP", "120")),
        # chunks shorter than this are junk (e.g. a lone "$ openapi: 3.0.3" line) and are not indexed
        min_chunk_chars=int(os.getenv("MIN_CHUNK_CHARS", "40")),
        embed_batch_size=int(os.getenv("EMBED_BATCH_SIZE", "32")),
        embed_max_workers=int(os.getenv("EMBED_MAX_WORKERS", "4")),
        ingest_file_workers=int(os.getenv("INGEST_FILE_WORKERS", "4")),
        request_timeout=float(os.getenv("REQUEST_TIMEOUT", "30")),
        # some networks advertise IPv6 but cannot route it; Python then waits ~30 s per connection before IPv4
        force_ipv4=os.getenv("FORCE_IPV4", "0") == "1",
        retrieval_modes=tuple(m.strip() for m in os.getenv("RETRIEVAL_MODES", "semantic,keyword,hybrid").split(",") if m.strip()),
        retrieval_default_mode=os.getenv("RETRIEVAL_DEFAULT_MODE", "hybrid"),
        retrieval_k=int(os.getenv("RETRIEVAL_K", "8")),
        fusion_weight=float(os.getenv("FUSION_WEIGHT", "0.5")),
        min_similarity=float(os.getenv("MIN_SIMILARITY", "0.30")),
        max_question_chars=int(os.getenv("MAX_QUESTION_CHARS", "2000")),
        agent_reasoning_effort=os.getenv("AGENT_REASONING_EFFORT", "low"),
        agent_max_tool_calls=int(os.getenv("AGENT_MAX_TOOL_CALLS", "4")),
        answer_check_enabled=os.getenv("ANSWER_CHECK_ENABLED", "1") == "1",
        answer_max_attempts=int(os.getenv("ANSWER_MAX_ATTEMPTS", "2")),
        answer_time_budget_s=int(os.getenv("ANSWER_TIME_BUDGET_S", "30")),
        answer_retry_strategy=os.getenv("ANSWER_RETRY_STRATEGY", "auto"),
        answer_on_fail=os.getenv("ANSWER_ON_FAIL", "partial"),
        crag_drop_weak=os.getenv("CRAG_DROP_WEAK", "1") == "1",
        crag_retry_k_multiplier=int(os.getenv("CRAG_RETRY_K_MULTIPLIER", "2")),
        crag_exact_path_keyword=os.getenv("CRAG_EXACT_PATH_KEYWORD", "1") == "1",
        feedback_enabled=os.getenv("FEEDBACK_ENABLED", "1") == "1",
        max_upload_mb=int(os.getenv("MAX_UPLOAD_MB", "20")),
        stale_days=int(os.getenv("STALE_DAYS", "7")),
        eval_max_concurrent_runs=int(os.getenv("EVAL_MAX_CONCURRENT_RUNS", "2")),
        eval_max_cost_usd=_optional_float(os.getenv("EVAL_MAX_COST_USD"), 2.0),
        llm_backup_cooldown_s=int(os.getenv("LLM_BACKUP_COOLDOWN_S", "60")),
        **_llm_env(os.getenv("CHAT_MODEL") or USE_BY_KEY["chat"].model),
    )


def _llm_env(chat_model: str) -> dict[str, str]:
    """Model, backup and effort per use from LLM_<USE>_MODEL / _BACKUP / _EFFORT (defaults: the registry's). A backup
    equal to its model is replaced by another registry model. JUDGE_MODEL, EVAL_REASONING_EFFORT and the
    *_PRICE_* variables are no longer read."""
    out: dict[str, str] = {}
    for key, use in USE_BY_KEY.items():
        env = f"LLM_{key.upper()}_"
        model = chat_model if key == "chat" else (os.getenv(env + "MODEL") or use.model)
        backup = os.getenv(env + "BACKUP") or use.backup
        if backup == model or backup == JEV:
            backup = other_than(model)
        out[f"llm_{key}_backup"] = backup
        if key != "chat":
            out[f"llm_{key}_model"] = model
            out[f"llm_{key}_effort"] = os.getenv(env + "EFFORT", use.effort)
    return out
