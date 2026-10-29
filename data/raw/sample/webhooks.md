# Acme Shop: Webhooks

Owner team: **Platform** (channel #platform).

Partners can register a URL with `POST /v2/webhooks` and receive events as HTTP POST requests.

## Events

| Event | Sent when |
| --- | --- |
| `order.created` | checkout finished and the order exists |
| `payment.succeeded` | a payment was paid |
| `payment.failed` | a payment failed |
| `refund.completed` | a refund reached the customer's bank |
| `customer.deleted` | a customer asked for account deletion |

## Delivery

- Each request carries `X-Acme-Signature`, an HMAC-SHA256 of the body with the webhook secret.
- Failed deliveries are retried 5 times with growing delays (1 min up to 6 hours).
- `GET /v2/webhooks/{webhookId}/deliveries` shows recent attempts.

## Request and response

### POST /v2/webhooks
- Request headers: `Authorization` (required)
- Request body (application/json): `url` (string, required); `events` (array, required)
- Response 201: webhook registered, body has `webhookId` and `secret`
- Response 400: `invalid_url`
