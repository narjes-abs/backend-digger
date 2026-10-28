from core.config import get_settings
from core.llm.registry import models_payload, price
from core.retrieval.config_view import config_payload


def test_config_payload_shape_and_prices():
    s = get_settings()
    p = config_payload(s)
    assert set(p) == {"modes", "default_mode", "k", "fusion_weight", "prices", "models", "eval_defaults"}
    assert p["k"] == s.retrieval_k and p["models"] == models_payload() == p["prices"]["models"]
    assert (p["prices"]["chat_in"], p["prices"]["chat_out"]) == price(s.chat_model)
    assert p["prices"]["chat_model"] == s.chat_model and p["prices"]["unit"] == "usd_per_1m_tokens"
    assert set(p["eval_defaults"]) == {"answer", "judge"}
