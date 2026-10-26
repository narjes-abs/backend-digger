"""Search modes and their settings (RETRIEVAL_MODES, RETRIEVAL_DEFAULT_MODE, RETRIEVAL_K, FUSION_WEIGHT)."""

from enum import StrEnum

from core.config import Settings, get_settings


class SearchMode(StrEnum):
    SEMANTIC = "semantic"
    KEYWORD = "keyword"
    HYBRID = "hybrid"


def enabled_modes(settings: Settings | None = None) -> list[SearchMode]:
    settings = settings or get_settings()
    modes = []
    for name in settings.retrieval_modes:
        try:
            modes.append(SearchMode(name))
        except ValueError:
            raise ValueError(f"unknown mode in RETRIEVAL_MODES: {name!r}") from None
    return modes


def default_mode(settings: Settings | None = None) -> SearchMode:
    return SearchMode((settings or get_settings()).retrieval_default_mode)
