# Acme Shop: Rate limits and errors

Owner team: **Platform**.

- Default limit: 120 requests per minute per access token; checkout endpoints: 30 per minute.
- Over the limit the API returns `429 too_many_requests` with a `Retry-After` header.
- Errors use one shape: `{"error": {"code": "cart_locked", "message": "...", "request_id": "..."}}`.
- Always log the `request_id` when contacting support.
