"""What a chat event may show to a given role. Pure functions, applied at the API boundary (no logic in core).

Role "developer": the full event. Any other role sees source TYPES only: file names, paths, locations and snippets are
removed from source events, result evidence, the "found in <file>" part of a result's match reason, and the done
event's coverage list. Raw tool calls and tool results (which carry the same data) are not sent at all.
"""

from core.contracts.chat_events import ChatEvent

_HIDDEN_FOR_USERS = {"tool_call", "tool_result"}
_FOUND_IN = "; found in "


def redact_event(event: ChatEvent, role: str) -> ChatEvent | None:
    """The event as `role` may see it, or None when it must not be sent at all."""
    if role == "developer":
        return event
    kind = event.type
    if kind in _HIDDEN_FOR_USERS:
        return None
    if kind == "source":
        return event.model_copy(update={"data": event.data.model_copy(update={"title": "", "location": "", "snippet": ""})})
    if kind == "result":
        d = event.data
        evidence = [e.model_copy(update={"source": "", "location": "", "snippet": ""}) for e in d.evidence]  # kind stays
        reason = d.match_reason.split(_FOUND_IN, 1)[0]
        return event.model_copy(update={"data": d.model_copy(update={"evidence": evidence, "match_reason": reason})})
    if kind == "done" and event.data.coverage:
        return event.model_copy(update={"data": event.data.model_copy(update={"coverage": None})})
    return event
