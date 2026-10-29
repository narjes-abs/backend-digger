from core.agent.results import parse_doc_spec

DOC = """## Request and response

### POST /v2/checkout
- Request headers: `Idempotency-Key` (optional); `X-Platform` (required)
- Request body (application/json): `cartId` (string, required); `quantity` (integer, optional)
- Response 201: order created
- Response 409: `cart_locked`

### GET /v2/orders
- Response 200: list of orders
"""


def test_parses_headers_body_and_responses_under_the_named_heading():
    request, responses = parse_doc_spec(DOC, "POST /v2/checkout")
    assert [(h.name, h.required) for h in request.headers] == [("Idempotency-Key", False), ("X-Platform", True)]
    assert request.body.content_type == "application/json"
    assert [(f.name, f.type, f.required) for f in request.body.fields] == [("cartId", "string", True), ("quantity", "integer", False)]
    assert [(r.status, r.description) for r in responses] == [(201, "order created"), (409, "`cart_locked`")]


def test_stops_at_the_next_heading():
    request, responses = parse_doc_spec(DOC, "GET /v2/orders")
    assert request is None
    assert [r.status for r in responses] == [200]


def test_nothing_invented_when_the_api_has_no_block():
    assert parse_doc_spec(DOC, "DELETE /v2/orders") == (None, None)
    assert parse_doc_spec("`POST /v2/checkout` creates an order.", "POST /v2/checkout") == (None, None)


def test_parses_sub_bullets_under_a_list_item():
    text = """- `POST /v2/payments` creates a payment.
  - Request headers: `Authorization` (required)
  - Response 201: payment created
- `GET /v2/payments/{id}` returns status.
  - Response 200: body has `status`
"""
    request, responses = parse_doc_spec(text, "POST /v2/payments")
    assert [h.name for h in request.headers] == ["Authorization"]
    assert [r.status for r in responses] == [201]
    assert parse_doc_spec(text, "GET /v2/payments/{id}")[1][0].status == 200


def test_api_key_matches_when_the_document_aligns_columns_with_extra_spaces():
    text = "  GET  /v2/orders   list orders\n      Request headers: `Authorization` (required)\n      Response 200: page of orders\n"
    request, responses = parse_doc_spec(text, "GET /v2/orders")
    assert request.headers[0].name == "Authorization" and responses[0].status == 200
