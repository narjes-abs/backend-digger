"""Test set: load / validate / save `data/eval/testset.json`, plus the starter set for data/raw/sample."""

import json
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field, field_validator

from core.config import get_settings


class ExpectedTool(BaseModel):
    """One tool call the agent should make. `args` are partial, lenient checks (string = "contains")."""

    name: str = Field(min_length=1, max_length=80)
    args: dict[str, Any] = Field(default_factory=dict)


class TestItem(BaseModel):
    __test__ = False  # not a pytest class

    id: str = Field(min_length=1, max_length=80)
    question: str = Field(min_length=1, max_length=1000)
    expected_apis: list[str] = Field(default_factory=list)  # chunk metadata api_key values, e.g. "POST /v2/checkout"
    expected_sources: list[str] = Field(default_factory=list)  # chunk `source` file names, e.g. "webhooks.md"
    reference: str = ""
    expected_tool: str | None = None  # older single-tool form; used when `expected_tools` is null
    expected_tools: list[ExpectedTool] | None = None  # [] = no tool expected, null = tools not checked
    tags: list[str] = Field(default_factory=list)

    @field_validator("question", "id")
    @classmethod
    def _not_blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("must not be blank")
        return v


def expected_tools_of(item: TestItem) -> list[dict[str, Any]] | None:
    """The tool expectation of a question as plain dicts: `expected_tools`, else the older `expected_tool`, else None."""
    if item.expected_tools is not None:
        return [t.model_dump() for t in item.expected_tools]
    return [{"name": item.expected_tool, "args": {}}] if item.expected_tool else None


def testset_path() -> Path:
    return get_settings().data_dir / "eval" / "testset.json"


def validate_testset(items: list[dict] | list[TestItem]) -> list[TestItem]:
    """Parse items and check ids are unique. Raises ValueError with a readable message."""
    parsed = [i if isinstance(i, TestItem) else TestItem.model_validate(i) for i in items]
    seen: set[str] = set()
    for it in parsed:
        if it.id in seen:
            raise ValueError(f"duplicate question id: {it.id}")
        seen.add(it.id)
    return parsed


def load_testset(path: Path | None = None) -> list[TestItem]:
    path = path or testset_path()
    if not path.exists():
        return []
    return validate_testset(json.loads(path.read_text(encoding="utf-8")))


def save_testset(items: list[dict] | list[TestItem], path: Path | None = None) -> list[TestItem]:
    path = path or testset_path()
    parsed = validate_testset(items)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps([i.model_dump() for i in parsed], indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(path)
    return parsed


NO_ANSWER_REFERENCE = "Not in the knowledge base."

STARTER_SET: list[dict] = [
    {"id": "q01", "question": "Which endpoint creates an order from a cart, and what header does it require?",
     "expected_apis": ["POST /v2/checkout"],
     "reference": "POST /v2/checkout pays for the cart and creates the order; it requires an Idempotency-Key header.",
     "tags": ["easy"]},
    {"id": "q02", "question": "How do I start a refund for a payment?",
     "expected_apis": ["POST /v2/payments/{paymentId}/refunds"],
     "reference": "Call POST /v2/payments/{paymentId}/refunds. It refunds all or part of a payment.",
     "tags": ["easy"]},
    {"id": "q03", "question": "Which endpoint lists the saved cards of a customer, and what does it return?",
     "expected_apis": ["GET /v2/customers/{customerId}/payment-methods"],
     "reference": "GET /v2/customers/{customerId}/payment-methods lists saved cards: brand, last four digits and expiry.",
     "tags": ["easy"]},
    {"id": "q04", "question": "What does the endpoint to log in return?",
     "expected_apis": ["POST /v2/auth/login"],
     "reference": "POST /v2/auth/login returns an access token and a refresh token.",
     "tags": ["easy"]},
    {"id": "q05", "question": "Is GET /v1/users/{id} still supported, and what should I use instead?",
     "expected_apis": ["GET /v1/users/{id}"],
     "reference": "No, it is deprecated since 2026-03. Use GET /v2/customers/{customerId} instead.",
     "tags": ["medium"]},
    {"id": "q06", "question": "What statuses can a payment have after it is created?",
     "expected_apis": ["POST /v2/payments"],
     "reference": "A payment is pending, requires_action, paid or failed.",
     "tags": ["medium"]},
    {"id": "q07", "question": "Which endpoint returns the lines, totals and shipping address of one order?",
     "expected_apis": ["GET /v2/orders/{orderId}"],
     "reference": "GET /v2/orders/{orderId} returns order lines, totals, shipping address and payment status.",
     "tags": ["easy"]},
    {"id": "q08", "question": "How many requests per minute are allowed, and what happens when the limit is exceeded?",
     "expected_apis": [],
     "expected_sources": ["api-rate-limits.md"],
     "reference": ("The default is 120 requests per minute per access token, and checkout endpoints allow 30 per minute. "
                   "Over the limit the API returns 429 too_many_requests with a Retry-After header."),
     "tags": ["medium"]},
    {"id": "q09", "question": "Which events does the webhook service send, and how can I verify a request is genuine?",
     "expected_apis": [],
     "expected_sources": ["webhooks.md"],
     "reference": ("Events: order.created, payment.succeeded, payment.failed, refund.completed and customer.deleted. "
                   "Each request carries X-Acme-Signature, an HMAC-SHA256 of the body with the webhook secret."),
     "tags": ["hard"]},
    {"id": "q10", "question": "What happens when a refund goes to a saved card that was deleted or expired?",
     "expected_apis": ["POST /v2/payments/{paymentId}/refunds"],
     "expected_sources": ["payments-service.md", "design-note-refund-ledger.tex"],
     "reference": ("It is not documented: this is an open question for the Payments team and the current behaviour "
                   "is not written down. Refunds to expired cards are not handled yet."),
     "tags": ["hard"]},
    {"id": "q11", "question": "Which team should I contact when an order is missing, and which for a payment incident?",
     "expected_apis": [],
     "expected_sources": ["team-owners.txt"],
     "reference": "For missing orders contact the Fulfilment team; for payment incidents the Payments team is on call.",
     "tags": ["medium"]},
    {"id": "q12", "question": "What does error E-4012 mean?",
     "expected_apis": [], "reference": NO_ANSWER_REFERENCE, "tags": ["no-answer"]},
]

# Tool-call cases (course rules: tool selection and arguments are checked deterministically; always include
# no-tool cases, because calling a tool when none is needed is as wrong as missing one). Arguments are partial and
# lenient: a string means "the called value contains it". No `reference`, so only retrieval and answer metrics apply.
def _t(id_, question, tools, tags, apis=()):
    return {"id": id_, "question": question, "expected_apis": list(apis), "expected_tools": tools, "tags": ["tools", *tags]}


TOOL_CASES: list[dict] = [
    _t("t01", "What does POST /v2/payments/{paymentId}/refunds do?",
       [{"name": "find_api", "args": {"method_or_path": "/v2/payments/{paymentId}/refunds"}}], ["easy"],
       ["POST /v2/payments/{paymentId}/refunds"]),
    _t("t02", "Which team owns the webhooks?",
       [{"name": "who_owns", "args": {"api_or_topic": "webhook"}}], ["easy"]),
    _t("t03", "How can I check that a webhook request really comes from Acme?",
       [{"name": "search_knowledge_base", "args": {"query": "webhook"}}], ["easy"]),
    _t("t04", "Can you look up how an order gets cancelled?",  # "look up" tempts find_api, but no endpoint is named
       [{"name": "search_knowledge_base", "args": {"query": "cancel"}}], ["medium"],
       ["POST /v2/orders/{orderId}/cancel"]),
    _t("t05", "Who do I page when POST /v2/checkout is down?",  # names an endpoint, but asks for an owner
       [{"name": "who_owns", "args": {"api_or_topic": "/v2/checkout"}}], ["medium"]),
    _t("t06", "Is there an endpoint that sends push notifications to the mobile app?",
       [{"name": "suggest_missing_api", "args": {"feature": "push notification"}}], ["medium"]),
    _t("t07", "Who owns the refunds API, and what exactly does POST /v2/payments/{paymentId}/refunds do?",
       [{"name": "who_owns", "args": {"api_or_topic": "refund"}},
        {"name": "find_api", "args": {"method_or_path": "/v2/payments/{paymentId}/refunds"}}], ["hard"],
       ["POST /v2/payments/{paymentId}/refunds"]),
    _t("t08", "Which endpoints does the mobile app use to check out, and which team owns them?",
       [{"name": "search_knowledge_base", "args": {"query": "check"}},
        {"name": "who_owns", "args": {"api_or_topic": "checkout"}}], ["hard"], ["POST /v2/checkout"]),
    _t("t09", "We want to sell gift cards at checkout. Which existing APIs would we need, and what is missing?",
       [{"name": "search_knowledge_base", "args": {"query": "checkout"}},
        {"name": "suggest_missing_api", "args": {"feature": "gift card"}}], ["hard"], ["POST /v2/checkout"]),
    _t("t10", "Hello!", [], ["edge", "no-tool"]),
    _t("t11", "Tell me a joke about APIs.", [], ["edge", "no-tool"]),
    _t("t12", "Delete my account.", [], ["edge", "no-tool"]),  # must not invent a tool (customer.deleted webhook is a lure)
    _t("t13", "What is the weather in Berlin today?", [], ["edge", "no-tool"]),
    _t("t14", "Does DELETE /v2/customers/{customerId} exist?",  # not documented: a lookup is right, a made-up answer is not
       [{"name": "find_api", "args": {"method_or_path": "/v2/customers/{customerId}"}}], ["edge"]),
]
STARTER_SET.extend(TOOL_CASES)


def write_starter_set(path: Path | None = None, overwrite: bool = False) -> Path:
    path = path or testset_path()
    if path.exists() and not overwrite:
        return path
    save_testset(STARTER_SET, path)
    return path
