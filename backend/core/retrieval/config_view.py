"""The retrieval config the client shows: modes, defaults, model prices and evaluation defaults of one profile."""

from typing import Any

from core.config import Settings
from core.llm.registry import models_payload, price
from core.retrieval.modes import default_mode, enabled_modes


def config_payload(s: Settings) -> dict[str, Any]:
    chat_in, chat_out = price(s.chat_model)
    judge_in, judge_out = price(s.llm_eval_judge_model, s.chat_model)
    models = models_payload()
    return {
        "modes": [m.value for m in enabled_modes(s)],
        "default_mode": default_mode(s).value,
        "k": s.retrieval_k,
        "fusion_weight": s.fusion_weight,
        "prices": {  # flat fields: the chat and judge models' registry prices (kept for older clients)
            "chat_in": chat_in, "chat_out": chat_out, "judge_in": judge_in, "judge_out": judge_out,
            "unit": "usd_per_1m_tokens", "chat_model": s.chat_model, "judge_model": s.llm_eval_judge_model,
            "models": models,
        },
        "models": models,  # the registry: [{id, label, price_in, price_out}]
        "eval_defaults": {  # what a new evaluation run starts with (the run picks its own models)
            part: {"model": getattr(s, f"llm_eval_{part}_model"), "backup": getattr(s, f"llm_eval_{part}_backup"),
                   "effort": getattr(s, f"llm_eval_{part}_effort")} for part in ("answer", "judge")},
    }
