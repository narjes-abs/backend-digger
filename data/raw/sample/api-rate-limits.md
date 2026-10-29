# Acme Shop: Rate limits and errors

Owner team: **Platform**.

- Default limit: 120 requests per minute per access token; checkout endpoints: 30 per minute.
- Over the limit the API returns `429 too_many_requests` with a `Retry-After` header.
- Errors use one shape: `{"error": {"code": "cart_locked", "message": "...", "request_id": "..."}}`.
- Always log the `request_id` when contacting support.

## Error response

- Any endpoint over the limit returns the shape below.
  - Response 429: `too_many_requests`, with a `Retry-After` header in seconds
  - Response 4xx and 5xx: body `{"error": {"code": ..., "message": ..., "request_id": ...}}`
