"""The results each conversation has found so far (process memory, the most recent MAX_SESSIONS conversations): a
follow-up's answer may point to them, and a selected result (`focus_id`) is looked up here."""

import threading
from collections import OrderedDict

from core.contracts.chat_events import ResultData

MAX_SESSIONS = 200

_lock = threading.Lock()
_by_session: "OrderedDict[str, dict[str, ResultData]]" = OrderedDict()


def remember(session_id: str, results: list[ResultData]) -> None:
    with _lock:
        bucket = _by_session.setdefault(session_id, {})
        _by_session.move_to_end(session_id)
        bucket.update({r.id: r for r in results})
        while len(_by_session) > MAX_SESSIONS:
            _by_session.popitem(last=False)


def session_results(session_id: str) -> dict[str, ResultData]:
    """A copy of the conversation's results by id (empty for a new one)."""
    with _lock:
        return dict(_by_session.get(session_id, {}))


def clear() -> None:
    """Forget every conversation's results (tests)."""
    with _lock:
        _by_session.clear()
