"""jev: a model option that is a selector. Where an LLM use has the model `jev`, a small picker LLM chooses which
concrete registry model runs. The choice is stored as `jev/<concrete id>` (see `registry.strip_jev`), so prices,
logs and runs name the model that really answered.

Granularity: chat, crag and assistant pick per question; eval uses pick once per run (a `cache` dict kept by the run,
so compared answers stay consistent). Any failure or invalid pick falls back to the use's default model."""

import dataclasses
import re
from collections.abc import Callable, Iterable

from core.config import Settings
from core.llm import registry as R

PICKER_MODEL = "anthropic/claude-haiku-5.5"  # fixed, cheap
PICKER_TIMEOUT_S = 10.0
Picker = Callable[[str], str]


def is_jev(model: str | None) -> bool:
    return model == R.JEV


def fallback_model(use: str) -> str:
    """The use's default model (registry), or DEFAULT_MODEL if that is not a concrete model."""
    default = R.USE_BY_KEY[use].model
    return default if default in R.BY_ID else R.DEFAULT_MODEL


def build_prompt(use: str, effort: str, question: str = "") -> str:
    u = R.USE_BY_KEY[use]
    models = "\n".join(f"- {m.id} | {m.label} | ${m.price_in:.2f} in / ${m.price_out:.2f} out per 1M tokens | {m.note}"
                       for m in R.MODELS)
    task = f"\nThe request (for context only):\n{question[:500]}\n" if question.strip() else ""
    return (f"You choose which language model runs one job. Phase: {u.key} ({u.label}). "
            f"Reasoning effort setting: {effort or 'model default'}.\n"
            f"Available models:\n{models}\n{task}\n"
            "Pick the cheapest model that can do this job well. Answer with exactly one model id from the list "
            "and nothing else.")


def parse_pick(text: str) -> str | None:
    """The registry model id named in the picker's reply, or None."""
    text = (text or "").strip().strip("`'\" \n")
    if text in R.BY_ID:
        return text
    found = [m.id for m in R.MODELS if re.search(rf"(?<![\w./-]){re.escape(m.id)}(?![\w./-])", text)]
    return found[0] if len(found) == 1 else None


def default_picker(settings: Settings) -> Picker:
    def pick(prompt: str) -> str:
        from core.agent.model import make_chat_model
        from core.llm.policy import record_tokens

        llm = make_chat_model(settings, model=PICKER_MODEL, effort="", timeout=PICKER_TIMEOUT_S, max_retries=0)
        out = llm.invoke(prompt)
        record_tokens("jev", PICKER_MODEL, out.usage_metadata)  # a paid call of the turn (not a fallback pair)
        return out.content if isinstance(out.content, str) else str(out.content)

    return pick


def choose(settings: Settings, use: str, question: str = "", *, picker: Picker | None = None) -> str:
    """The concrete model id for `use`: the picker's choice, else the use's default model."""
    effort = str(getattr(settings, R.setting_keys(use)[2], "") or "")
    try:
        picked = parse_pick((picker or default_picker(settings))(build_prompt(use, effort, question)))
    except Exception as exc:  # noqa: BLE001  any failure falls back
        _warn(use, f"{type(exc).__name__}: {exc}")
        picked = None
    if picked is None:
        _warn(use, "invalid pick")
        return fallback_model(use)
    return picked


def _warn(use: str, why: str) -> None:
    from core.logs import get_logger

    get_logger("agent").warning("jev picker failed for %s (%s): using the default model", use, why[:200])


def resolve(settings: Settings, use: str, question: str = "", *, picker: Picker | None = None,
            cache: dict[str, str] | None = None) -> Settings:
    """`settings` with `use` resolved: model `jev/<concrete id>`; a backup that is `jev` or equals the pick becomes
    another model. Unchanged when the use's model is not `jev`. With a `cache` (one per eval run) the use is picked
    once and the same model is reused."""
    model_key, backup_key, _effort = R.setting_keys(use)
    if not is_jev(getattr(settings, model_key, "")):
        return settings
    if cache is not None and use in cache:
        chosen = cache[use]
    else:
        chosen = choose(settings, use, question, picker=picker)
        if cache is not None:
            cache[use] = chosen
    backup = getattr(settings, backup_key, "")
    if not backup or is_jev(backup) or R.strip_jev(backup) == chosen:
        backup = R.other_than(chosen)
    return dataclasses.replace(settings, **{model_key: R.JEV_PREFIX + chosen, backup_key: backup})


def resolve_uses(settings: Settings, uses: Iterable[str], question: str = "", *, picker: Picker | None = None,
                 cache: dict[str, str] | None = None) -> Settings:
    for use in uses:
        settings = resolve(settings, use, question, picker=picker, cache=cache)
    return settings
