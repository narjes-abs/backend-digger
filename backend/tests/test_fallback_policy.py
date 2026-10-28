"""The fallback policy core (`core.llm.policy`), driven without a model: one test per decision."""

import httpx
import pytest

from core.llm import policy as P

MAIN, BACKUP = "main-model", "backup-model"


class Clock:
    t = 1_800_000_000.0

    def __call__(self) -> float:
        return self.t


class HttpError(Exception):
    def __init__(self, code: int) -> None:
        super().__init__(str(code))
        self.status_code = code


@pytest.fixture
def clock(monkeypatch):
    c = Clock()
    monkeypatch.setattr(P.STICKY, "clock", c)
    return c


def pair(has_backup: bool = True) -> P._Pair:
    return P._Pair("chat", MAIN, BACKUP if has_backup else "", "agent", has_backup)


@pytest.mark.parametrize("exc", [HttpError(503), HttpError(429), HttpError(408), TimeoutError(), httpx.ConnectError("x")])
def test_provider_errors_are_retryable(exc):
    assert P.is_provider_error(exc)


@pytest.mark.parametrize("exc", [HttpError(400), HttpError(404), ValueError("bad content")])
def test_request_errors_are_not_retryable(exc):
    assert not P.is_provider_error(exc)
    run = P.FallbackRun(pair())
    with pytest.raises(type(exc)):
        run.failed(0, exc)  # no backup attempt, no cooldown
    assert not P.STICKY.active("chat", MAIN)


def test_retryable_main_failure_moves_to_the_backup_and_opens_the_cooldown(clock):
    run = P.FallbackRun(pair())
    assert run.order == ("main", "backup")
    run.failed(0, HttpError(503))  # returns: go on with step 1
    assert P.STICKY.active("chat", MAIN)
    assert run.succeeded(1) == BACKUP
    with pytest.raises(P.ModelUnavailable):
        P.FallbackRun(pair()).failed(1, HttpError(503))


def test_no_backup_never_falls_back():
    with pytest.raises(HttpError):
        P.FallbackRun(pair(has_backup=False)).failed(0, HttpError(503))


def test_open_cooldown_skips_the_main_until_it_ends(clock):
    P.FallbackRun(pair()).failed(0, HttpError(503))
    run = P.FallbackRun(pair())
    assert run.sticky and run.order == ("backup", "main")
    clock.t += P.backup_cooldown_s() + 1
    run = P.FallbackRun(pair())
    assert not run.sticky and run.order == ("main", "backup")
    run.succeeded(0)  # a main success closes the (expired) cooldown
    assert ("chat", MAIN) not in P.STICKY._opened


def test_model_used_is_recorded():
    with P.use_recorder() as rec:
        P.record_used("chat", MAIN)
        P.record_used("chat", BACKUP, agent=True)
        P.record_used("chat", "")  # an unknown id is not recorded
        P.note_fallback("chat", MAIN, BACKUP, HttpError(503))
    assert rec["calls"] == [("chat", MAIN), ("chat", BACKUP)]
    assert rec["agent"] == BACKUP and rec["fallbacks"] == [("chat", MAIN, BACKUP)]
    P.record_used("chat", MAIN)  # outside a recorder: a no-op
