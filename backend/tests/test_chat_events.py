import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from core.contracts.chat_events import ChatEventAdapter, ChatRequest, DoneData

MOCKS = Path(__file__).resolve().parents[2] / "mocks" / "conversations"
FILES = sorted(MOCKS.glob("*.json"))


def test_mock_files_found():
    assert {f.stem for f in FILES} >= {"normal", "many", "suggest", "nothing"}


@pytest.mark.parametrize("path", FILES, ids=lambda p: p.stem)
def test_every_mock_event_validates(path):
    scenario = json.loads(path.read_text(encoding="utf-8"))
    events = scenario["events"] + scenario["focused_reply"]
    assert events
    for raw in events:
        event = ChatEventAdapter.validate_python(raw)
        assert event.type == raw["type"]
        # round trip keeps the data (None fields are left out)
        assert event.model_dump(mode="json", exclude_none=True)["data"] == raw["data"]


def test_request_focus_id_optional():
    assert ChatRequest(session_id="s", message="hi").focus_id is None
    assert ChatRequest(session_id="s", message="hi", focus_id="r1").focus_id == "r1"


def test_unknown_type_rejected():
    with pytest.raises(ValidationError):
        ChatEventAdapter.validate_python({"v": 1, "session_id": "s", "seq": 0, "type": "nope", "data": {}})


def test_wrong_version_rejected():
    with pytest.raises(ValidationError):
        ChatEventAdapter.validate_python(
            {"v": 2, "session_id": "s", "seq": 0, "type": "token", "data": {"text": "x"}}
        )


def test_done_optional_fields():
    d = DoneData(message_id="m1")
    assert d.usage is None and d.follow_ups is None and d.coverage is None
