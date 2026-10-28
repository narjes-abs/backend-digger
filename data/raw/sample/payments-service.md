# Acme Shop: Payments service

Owner team: **Payments** (channel #payments).

## Endpoints

- `POST /v2/payments` creates a payment for a cart. Body: `amount`, `currency`, `payment_method_id`.
- `GET /v2/payments/{paymentId}` returns status: `pending`, `requires_action`, `paid`, `failed`.
- `POST /v2/payments/{paymentId}/capture` captures an authorised payment (used for pre-orders).

## Saved cards

Customers can save a card for later purchases.

- `POST /v2/customers/{customerId}/payment-methods` stores a card token from the card form; the shop never sees the card number.
- `GET /v2/customers/{customerId}/payment-methods` lists saved cards (brand, last four digits, expiry).
- `DELETE /v2/customers/{customerId}/payment-methods/{methodId}` removes a saved card.
- At checkout the client sends the saved card's `payment_method_id` to `POST /v2/checkout`; Payments charges it directly.

## Refunds

Refunds are started by support staff or by the customer in the app: `POST /v2/payments/{paymentId}/refunds`.

TODO: document what happens when the original payment used a saved card that has since been deleted or expired.
(Open question for the Payments team. The current behaviour is not written down anywhere.)
