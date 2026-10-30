"""Shared pytest fixtures."""

from pathlib import Path

import pytest

_DATA_ENV = ("DATA_DIR", "DB_DIR", "LOGS_DIR", "FAILED_DIR", "RAW_DIR")


def _reset_caches() -> None:
    """Drop everything that remembers a data path, so the next use re-reads the settings."""
    from core.agent import memory, runtime
    from core.llm.policy import reset_sticky
    from core.logs import reset_loggers
    from core.tools import _common

    reset_loggers()
    reset_sticky()
    _common.set_default_stores(None)
    runtime.reset_runtimes()
    memory.clear()


@pytest.fixture(autouse=True)
def _isolated_data_dirs(tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch):
    """Point every data path at a temp folder so tests never touch the real data/ folder."""
    root = tmp_path_factory.mktemp("data_root")
    monkeypatch.setenv("DATA_DIR", str(root))
    for name, sub in (("DB_DIR", "db"), ("LOGS_DIR", "logs"), ("FAILED_DIR", "failed"), ("RAW_DIR", "raw")):
        monkeypatch.setenv(name, str(root / sub))
    _reset_caches()
    yield
    _reset_caches()


@pytest.fixture
def tmp_data_dir(tmp_path: Path) -> Path:
    """An empty temporary data folder (use as db_dir / data_dir in tests)."""
    d = tmp_path / "data"
    d.mkdir()
    return d


@pytest.fixture(autouse=True)
def _signed_in_developer(monkeypatch: pytest.MonkeyPatch):
    """Existing API tests run as a signed-in developer (no Clerk, no network). test_auth.py restores the real check."""
    from api import auth

    monkeypatch.setattr(auth, "current_user", lambda request: auth.AuthUser("user_test", "developer"))
