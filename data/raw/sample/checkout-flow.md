# Acme Shop: Checkout flow

Owner team: **Storefront** (channel #storefront). Platforms: web and mobile (iOS, Android).

## Steps

1. The client creates a cart with `POST /v2/carts` and adds items with `POST /v2/carts/{cartId}/items`.
2. Shipping options come from `GET /v2/carts/{cartId}/shipping-options`.
3. The client calls `POST /v2/checkout` with the cart id, shipping option and a payment method id.
4. Checkout calls the Payments service (`POST /v2/payments`) and, on success, creates the order via the Orders service.
5. The response contains the order id and the payment status.

## Rules

- The cart is locked as soon as payment starts; changes return `409 cart_locked`.
- Guest checkout is allowed on web; mobile requires a signed-in customer (see auth).
- A checkout can be retried safely with the same `Idempotency-Key` header (valid for 24 hours).

## Platform notes

The mobile apps use the same endpoints but send `X-Platform: ios` or `X-Platform: android`. Web sends `X-Platform: web`.
The mobile apps show an extra 3-D Secure screen when the payment response has `status: requires_action`.
