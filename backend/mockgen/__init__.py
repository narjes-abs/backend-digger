"""Feed mock: a messy, fake documentation corpus with an expectations file (see generate.py)."""

from .generate import FOLDER_RE, generate, list_prompts

__all__ = ["FOLDER_RE", "generate", "list_prompts"]
