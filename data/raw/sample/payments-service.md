# Acme Shop: Payments service

Owner team: **Payments** (channel #payments).

## Endpoints

- `POST /v2/payments` creates a payment for a cart. Body: `amount`, `currency`, `payment_method_id`.
  - Request headers: `Authorization` (required); `Idempotency-Key` (optional)
  - Request body (application/json): `amount` (integer, required); `currency` (string, required); `payment_method_id` (string, required)
  - Response 201: payment created, body has `paymentId` and `status`
  - Response 402: payment declined
- `GET /v2/payments/{paymentId}` returns status: `pending`, `requires_action`, `paid`, `failed`.
  - Request headers: `Authorization` (required)
  - Response 200: body has `status` (pending, requires_action, paid or failed)
  - Response 404: `payment_not_found`
- `POST /v2/payments/{paymentId}/capture` captures an authorised payment (used for pre-orders).
  - Request headers: `Authorization` (required)
  - Response 200: payment captured, body has `status`
  - Response 409: `not_authorised`

## Saved cards

Customers can save a card for later purchases.

- `POST /v2/customers/{customerId}/payment-methods` stores a card token from the card form; the shop never sees the card number.
  - Request headers: `Authorization` (required)
  - Request body (application/json): `card_token` (string, required)
  - Response 201: card saved, body has `methodId`, `brand` and `last4`
- `GET /v2/customers/{customerId}/payment-methods` lists saved cards (brand, last four digits, expiry).
  - Request headers: `Authorization` (required)
  - Response 200: list of saved cards with `brand`, `last4` and `expiry`
- `DELETE /v2/customers/{customerId}/payment-methods/{methodId}` removes a saved card.
  - Request headers: `Authorization` (required)
  - Response 204: card removed
  - Response 404: `method_not_found`
- At checkout the client sends the saved card's `payment_method_id` to `POST /v2/checkout`; Payments charges it directly.

## Refunds

Refunds are started by support staff or by the customer in the app:

- `POST /v2/payments/{paymentId}/refunds` starts a refund.
  - Request headers: `Authorization` (required); `Idempotency-Key` (optional)
  - Request body (application/json): `amount` (integer, optional, full amount when left out); `reason` (string, optional)
  - Response 201: refund started, body has `refundId` and `status`
  - Response 409: `already_refunded`, the payment has no refundable amount left

TODO: document what happens when the original payment used a saved card that has since been deleted or expired.
(Open question for the Payments team. The current behaviour is not written down anywhere.)
