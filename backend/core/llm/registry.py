"""The LLM registry: the chat models the product may use, their prices, and the five uses (jobs) that each pick a
model, a backup and a reasoning effort. The single source of truth for prices (USD per 1M tokens): no price settings,
no price env vars. The embedding model is not part of this."""

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class ModelInfo:
    id: str
    label: str
    price_in: float  # USD per 1M input tokens
    price_out: float  # USD per 1M output tokens


MODELS: tuple[ModelInfo, ...] = (
    ModelInfo("openai/gpt-5-mini", "GPT-5 mini", 0.25, 2.00),
    ModelInfo("openai/gpt-4.1-mini", "GPT-4.1 mini", 0.40, 1.60),
    ModelInfo("anthropic/claude-haiku-5.5", "Claude Haiku 5.5", 0.10, 0.50),
    ModelInfo("anthropic/claude-haiku-4.5", "Claude Haiku 4.5", 1.00, 5.00),
    ModelInfo("google/gemini-2.5-flash", "Gemini 2.5 Flash", 0.30, 2.50),
)
BY_ID: dict[str, ModelInfo] = {m.id: m for m in MODELS}
DEFAULT_MODEL = MODELS[0].id


@dataclass(frozen=True)
class Use:
    key: str
    label: str
    model: str  # default model
    backup: str  # default backup (must differ from model)
    effort: str  # default reasoning effort
    area: str  # log area of its calls ("agent" or "eval")


USES: tuple[Use, ...] = (
    Use("chat", "User chat", "openai/gpt-5-mini", "anthropic/claude-haiku-5.5", "low", "agent"),
    Use("crag", "Corrective RAG", "anthropic/claude-haiku-5.5", "openai/gpt-5-mini", "low", "agent"),
    Use("eval_answer", "Evaluation answer", "openai/gpt-5-mini", "anthropic/claude-haiku-5.5", "low", "eval"),
    Use("eval_judge", "Evaluation judge", "google/gemini-2.5-flash", "openai/gpt-5-mini", "low", "eval"),
    Use("assistant", "Assistant", "openai/gpt-5-mini", "google/gemini-2.5-flash", "low", "agent"),
)
USE_BY_KEY: dict[str, Use] = {u.key: u for u in USES}


def setting_keys(use: str) -> tuple[str, str, str]:
    """(model, backup, effort) setting keys of a use. `chat` keeps the older keys `chat_model` and
    `agent_reasoning_effort` (stored profiles keep working)."""
    if use == "chat":
        return "chat_model", "llm_chat_backup", "agent_reasoning_effort"
    return f"llm_{use}_model", f"llm_{use}_backup", f"llm_{use}_effort"


def model_for(settings: Any, use: str) -> tuple[str, str, str]:
    """(model, backup, effort) of a use in `settings`."""
    keys = setting_keys(use)
    return tuple(str(getattr(settings, k, "") or "") for k in keys)  # type: ignore[return-value]


def lookup(model_id: str | None) -> ModelInfo | None:
    """The registry entry of an id: exact, else without a provider prefix or with a dated / suffixed name (providers
    may report e.g. `gpt-5-mini-2025-08-07` for `openai/gpt-5-mini`)."""
    if not model_id:
        return None
    if model_id in BY_ID:
        return BY_ID[model_id]
    bare = model_id.split("/", 1)[-1]
    for m in MODELS:
        short = m.id.split("/", 1)[-1]
        if bare == short or bare.startswith((short + "-", short + ":")):
            return m
    return None


_warned: set[str] = set()


def price(model_id: str | None, fallback: str | None = None) -> tuple[float, float]:
    """(price_in, price_out) per 1M tokens of a model. An unknown id is priced as `fallback` (the chat model), else as
    the default model; logged once per id."""
    info = lookup(model_id)
    if info is not None:
        return info.price_in, info.price_out
    alt = lookup(fallback) or BY_ID[DEFAULT_MODEL]
    if model_id and model_id not in _warned:
        from core.logs import get_logger  # lazy: core.config imports this module

        _warned.add(model_id)
        get_logger("agent").warning("unknown model %r: priced as %s", model_id, alt.id)
    return alt.price_in, alt.price_out


def other_than(model_id: str) -> str:
    """The first registry model that is not `model_id` (a backup that differs from the model)."""
    return next(m.id for m in MODELS if m.id != model_id)


def option_label(m: ModelInfo) -> str:
    return f"{m.label} (${m.price_in:.2f} / ${m.price_out:.2f} per 1M)"


def models_payload() -> list[dict[str, Any]]:
    """[{id, label, price_in, price_out}] for the console (pricing)."""
    return [{"id": m.id, "label": m.label, "price_in": m.price_in, "price_out": m.price_out} for m in MODELS]
