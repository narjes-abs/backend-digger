# Acme Shop: Checkout flow

Owner team: **Storefront** (channel #storefront). Platforms: web and mobile (iOS, Android).

## Steps

1. The client creates a cart with `POST /v2/carts`.
   - Request headers: `X-Platform` (required); `Authorization` (optional)
   - Request body (application/json): `currency` (string, required)
   - Response 201: cart created, body has `cartId`
   - Response 400: `invalid_currency`
2. It adds items with `POST /v2/carts/{cartId}/items`.
   - Request headers: `X-Platform` (required)
   - Request body (application/json): `sku` (string, required); `quantity` (integer, required)
   - Response 200: item added, body has the updated cart
   - Response 409: `cart_locked`, payment already started
3. Shipping options come from `GET /v2/carts/{cartId}/shipping-options`.
   - Request headers: `X-Platform` (required)
   - Response 200: list of shipping options with `id`, `label` and `price`
   - Response 404: `cart_not_found`
4. The client calls `POST /v2/checkout` with the cart id, shipping option and a payment method id.
   - Request headers: `Idempotency-Key` (optional); `X-Platform` (required); `Authorization` (required except guest checkout on web)
   - Request body (application/json): `cartId` (string, required); `shippingOptionId` (string, required); `paymentMethodId` (string, required)
   - Response 201: order created, body has `orderId` and `paymentStatus`
   - Response 402: payment failed, body has the failure reason
   - Response 409: `cart_locked`, the cart is locked while payment runs
5. Checkout calls the Payments service (`POST /v2/payments`) and, on success, creates the order via the Orders service.
6. The response contains the order id and the payment status.

## Rules

- The cart is locked as soon as payment starts; changes return `409 cart_locked`.
- Guest checkout is allowed on web; mobile requires a signed-in customer (see auth).
- A checkout can be retried safely with the same `Idempotency-Key` header (valid for 24 hours).

## Platform notes

The mobile apps use the same endpoints but send `X-Platform: ios` or `X-Platform: android`. Web sends `X-Platform: web`.
The mobile apps show an extra 3-D Secure screen when the payment response has `status: requires_action`.
