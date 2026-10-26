from langchain_core.documents import Document

from core.ingest.metadata import extract_api_metadata


def doc(text, type_="md", location="document"):
    return Document(page_content=text, metadata={"type": type_, "location": location})


def test_openapi_single_method_node():
    d = doc(
        "paths./v2/payments/{paymentId}/refunds.post\nsummary: Refund a payment\nx-team: Payments\n"
        "tags[0]: refunds\ntags[1]: payments\nx-platforms[0]: web\nx-platforms[1]: ios\ndeprecated: False",
        "json",
        "paths./v2/payments/{paymentId}/refunds.post",
    )
    m = extract_api_metadata(d)
    assert m["method"] == "POST" and m["path"] == "/v2/payments/{paymentId}/refunds"
    assert m["api_key"] == "POST /v2/payments/{paymentId}/refunds"
    assert m["team"] == "Payments" and m["status"] == "active"
    assert m["tags"] == "refunds,payments" and m["platforms"] == "web,ios"


def test_openapi_path_node_with_method_prefix():
    d = doc(
        "paths./v1/users/{id}\nget.summary: Get user (deprecated)\nget.description: Deprecated since 2026-03. "
        "Use GET /v2/customers/{customerId} instead.\nget.deprecated: True",
        "json",
        "paths./v1/users/{id}",
    )
    m = extract_api_metadata(d)
    assert m["api_key"] == "GET /v1/users/{id}" and m["status"] == "deprecated"
    assert m["apis_mentioned"] == "GET /v2/customers/{customerId},GET /v1/users/{id}"


def test_path_node_with_two_methods_has_path_but_no_api_key():
    d = doc("paths./v2/carts\nget.summary: a\npost.summary: b", "json", "paths./v2/carts")
    m = extract_api_metadata(d)
    assert m["path"] == "/v2/carts" and "method" not in m and "api_key" not in m
    assert m["apis_mentioned"] == "GET /v2/carts,POST /v2/carts"


def test_path_with_dot_in_openapi_location():
    m = extract_api_metadata(doc("paths./v2/files/report.json.get\nsummary: x", "json", "paths./v2/files/report.json.get"))
    assert m["path"] == "/v2/files/report.json" and m["method"] == "GET"


def test_postman_single_request():
    d = doc(
        "item[0].item[1]\nname: Cancel order\nrequest.method: POST\nrequest.url.raw: {{baseUrl}}/v2/orders/1001/cancel?x=1",
        "json",
        "item[0].item[1]",
    )
    m = extract_api_metadata(d)
    assert m["api_key"] == "POST /v2/orders/1001/cancel"


def test_postman_group_lists_all_requests_without_api_key():
    d = doc(
        "item[0]\nitem[0].request.method: GET\nitem[0].request.url.raw: {{baseUrl}}/v2/orders?customerId=1\n"
        "item[1].request.method: POST\nitem[1].request.url.raw: {{baseUrl}}/v2/orders/1/cancel",
        "json",
        "item[0]",
    )
    m = extract_api_metadata(d)
    assert "api_key" not in m
    assert m["apis_mentioned"] == "GET /v2/orders,POST /v2/orders/1/cancel"


def test_text_owner_team_and_platforms():
    m = extract_api_metadata(doc("# Checkout\nOwner team: **Storefront** (channel #storefront). Platforms: web and mobile (iOS, Android).\n"))
    assert m["team"] == "Storefront" and m["platforms"] == "web,mobile,iOS,Android"
    assert extract_api_metadata(doc("Owner team: Fulfilment (channel #fulfilment)"))["team"] == "Fulfilment"


def test_platform_sentence_is_not_a_platform_list():
    m = extract_api_metadata(doc("Platforms: the web shop is built by Storefront-Web, the iOS and Android apps by Storefront-Mobile."))
    assert "platforms" not in m


def test_text_apis_mentioned_and_deprecated():
    m = extract_api_metadata(doc("`GET /v1/users/{id}` is deprecated since 2026-03. Use `GET /v2/customers/{customerId}`. Then POST /v2/auth/login."))
    assert m["apis_mentioned"] == "GET /v1/users/{id},GET /v2/customers/{customerId},POST /v2/auth/login"
    assert m["status"] == "deprecated"
    assert "api_key" not in m and "method" not in m


def test_nothing_found_means_no_keys():
    assert extract_api_metadata(doc("The orders service lists orders for a customer.")) == {}


def test_not_deprecated_is_not_deprecated():
    assert "status" not in extract_api_metadata(doc("This endpoint is not deprecated."))


def test_values_are_scalars():
    m = extract_api_metadata(doc("paths./a.get\ntags[0]: x\ntags[1]: y", "json", "paths./a.get"))
    assert all(isinstance(v, (str, int, float, bool)) for v in m.values())


def test_doc_metadata_text_and_json_info():
    from core.ingest.metadata import extract_doc_metadata

    md = [doc("# T\nOwner team: **Payments** (x). Platforms: web, ios.\nmore")]
    assert extract_doc_metadata(md) == {"team": "Payments", "platforms": "web,ios"}
    js = [doc("info\nx-team: Platform", "json", "info"), doc("paths./a.get\nx-team: Other", "json", "paths./a.get")]
    assert extract_doc_metadata(js) == {"team": "Platform"}
    assert extract_doc_metadata([doc("nothing here")]) == {}
