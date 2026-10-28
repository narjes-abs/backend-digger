"""Chat request and events, exactly as in docs/contract.md (v1 + chat-page fields + structured answers) and
frontend/src/api/types.ts.

Field names match the TypeScript shapes. Change only by adding. `ChatEventAdapter` validates one raw event dict.
"""

from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, TypeAdapter


class ChatRequest(BaseModel):
    session_id: str
    message: str
    focus_id: str | None = None  # id of the selected result; the answer focuses on it
    profile_id: str | None = None  # pipeline profile to answer with (default: the active one)


class Evidence(BaseModel):
    kind: Literal["chunk", "spec", "code"]
    source: str
    location: str
    snippet: str


class Suggestion(BaseModel):
    enough_info: bool
    why: str
    near: list[str]


class HeaderSpec(BaseModel):
    name: str
    required: bool
    example: str | None = None
    note: str | None = None


class FieldSpec(BaseModel):
    name: str
    type: str
    required: bool
    note: str | None = None


class BodySpec(BaseModel):
    content_type: str
    fields: list[FieldSpec] | None = None
    example: Any = None


class RequestSpec(BaseModel):
    headers: list[HeaderSpec]
    query: list[FieldSpec] | None = None
    body: BodySpec | None = None


class ResponseSpec(BaseModel):
    status: int
    description: str
    example: Any = None


class ResultData(BaseModel):
    id: str
    api_key: str
    group: str  # open string: swagger_postman, git_scrape, docs, suggested, or any new kind
    method: str
    path: str
    title: str
    score: float
    match_reason: str
    team: str | None = None
    status: Literal["active", "deprecated"]
    platforms: list[Literal["web", "mobile"]]
    last_updated: str | None = None
    conflict: str | None = None
    evidence: list[Evidence]
    suggestion: Suggestion | None = None
    request: RequestSpec | None = None
    responses: list[ResponseSpec] | None = None


class StatusData(BaseModel):
    stage: Literal["retrieving", "thinking", "calling_tool", "writing"]
    label: str
    # stable id of the step ("understand", "rephrase", "search", "lookup", "owner", "gaps", "compare", "check",
    # "recheck", "write"); the chat page words it for users. Absent on older events and on the developer assistant.
    step: str | None = None


class SourceData(BaseModel):
    id: str
    title: str
    location: str
    snippet: str
    score: float


class ToolCallData(BaseModel):
    call_id: str
    name: str
    args: dict[str, Any]


class ToolResultData(BaseModel):
    call_id: str
    name: str
    ok: bool
    result: dict[str, Any]
    ms: float


class TokenData(BaseModel):
    text: str


class ErrorData(BaseModel):
    code: str
    message: str
    recoverable: bool


class ModelUsage(BaseModel):
    """Tokens one model spent in one LLM use of the turn (`use`: chat, crag, jev, ...); `model` None = not known."""

    use: str
    model: str | None = None
    input_tokens: int
    output_tokens: int


class Usage(BaseModel):
    """The turn's totals; `by_model` splits them by the model that answered each call (price each part at its own
    model). Absent from older backends: price the totals at `done.model`."""

    input_tokens: int
    output_tokens: int
    by_model: list[ModelUsage] | None = None


class Coverage(BaseModel):
    source: str
    indexed_at: str


class AnswerItem(BaseModel):
    label: str
    api_key: str | None = None
    detail: str = ""
    missing: bool = False  # the API does not exist yet
    replaced_by: str | None = None
    result_id: str | None = None  # (code) id of the matching result
    status: Literal["active", "deprecated"] | None = None  # (code) from that result


class AnswerData(BaseModel):
    """The structured answer (`answer` event). The model writes kind, headline, items, warnings, not_covered and
    choices; code fills the rest from the matched results, so no field carries a file name."""

    kind: Literal["search", "how_to", "question", "clarify", "unrelated", "no_answer"]
    headline: str
    confidence: Literal["strong", "weak"] = "strong"
    numbered: bool = False
    items: list[AnswerItem] = Field(default_factory=list)
    more_count: int = 0
    warnings: list[str] = Field(default_factory=list)
    not_covered: list[str] = Field(default_factory=list)
    choices: list[str] = Field(default_factory=list)
    sources: list[str] = Field(default_factory=list)  # group keys of the used results
    feedback: bool = True


class AnswerCheck(BaseModel):
    status: Literal["pass", "retried", "partial", "skipped"]
    attempts: int
    reasons: list[str]
    ms: float


class DoneData(BaseModel):
    message_id: str
    usage: Usage | None = None
    follow_ups: list[str] | None = None
    coverage: list[Coverage] | None = None
    answer_check: AnswerCheck | None = None
    model: str | None = None  # registry id of the model that answered (the backup's after a fallback); omitted when unknown


class UiActionData(BaseModel):
    """Developer-assistant only: ask the console to show something (navigate, highlight a target, scroll to it)."""

    action: Literal["navigate", "highlight", "scroll"]
    route: str | None = None  # navigate: console route with query, e.g. /dev/evaluation?tab=compare
    target: str | None = None  # highlight / scroll: id of an element the page or the console map declares
    label: str | None = None  # human name, e.g. "Faithfulness"


class _Envelope(BaseModel):
    v: Literal[1] = 1
    session_id: str
    seq: int


class StatusEvent(_Envelope):
    type: Literal["status"] = "status"
    data: StatusData


class SourceEvent(_Envelope):
    type: Literal["source"] = "source"
    data: SourceData


class ToolCallEvent(_Envelope):
    type: Literal["tool_call"] = "tool_call"
    data: ToolCallData


class ToolResultEvent(_Envelope):
    type: Literal["tool_result"] = "tool_result"
    data: ToolResultData


class ResultEvent(_Envelope):
    type: Literal["result"] = "result"
    data: ResultData


class AnswerEvent(_Envelope):
    type: Literal["answer"] = "answer"
    data: AnswerData


class TokenEvent(_Envelope):
    type: Literal["token"] = "token"
    data: TokenData


class ErrorEvent(_Envelope):
    type: Literal["error"] = "error"
    data: ErrorData


class UiActionEvent(_Envelope):
    type: Literal["ui_action"] = "ui_action"
    data: UiActionData


class DoneEvent(_Envelope):
    type: Literal["done"] = "done"
    data: DoneData


ChatEvent = Annotated[
    StatusEvent | SourceEvent | ToolCallEvent | ToolResultEvent | ResultEvent | AnswerEvent | TokenEvent | UiActionEvent | ErrorEvent
    | DoneEvent,
    Field(discriminator="type"),
]
ChatEventAdapter: TypeAdapter[ChatEvent] = TypeAdapter(ChatEvent)
