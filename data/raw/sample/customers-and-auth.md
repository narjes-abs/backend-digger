# Acme Shop: Customers and authentication

Owner team: **Identity** (channel #identity).

## Authentication

- `POST /v2/auth/login` with email and password returns an access token (15 minutes) and a refresh token (30 days).
  - Request body (application/json): `email` (string, required); `password` (string, required)
  - Response 200: body has `accessToken` (15 minutes) and `refreshToken` (30 days)
  - Response 401: `invalid_credentials`
- `POST /v2/auth/refresh` exchanges a refresh token for a new access token.
  - Request body (application/json): `refreshToken` (string, required)
  - Response 200: body has a new `accessToken`
  - Response 401: `refresh_token_expired`
- `POST /v2/auth/logout` revokes the refresh token.
- Send the access token as `Authorization: Bearer <token>` on every call except login, refresh and guest checkout.
- Mobile apps store tokens in the system keychain; web uses an HTTP-only cookie.

## Customers

- `POST /v2/customers` registers a customer.
  - Request body (application/json): `email` (string, required); `password` (string, required); `name` (string, optional)
  - Response 201: customer created, body has `customerId`
  - Response 409: `email_taken`
- `GET /v2/customers/{customerId}` returns the profile and default address.
  - Request headers: `Authorization` (required)
  - Response 200: profile and default address
  - Response 404: `customer_not_found`
- `PATCH /v2/customers/{customerId}` updates name, phone or default address.
- `GET /v2/customers/{customerId}/addresses` lists saved addresses.

## Deprecated

- `GET /v1/users/{id}` is deprecated since 2026-03 and will be removed in 2027-01. Use `GET /v2/customers/{customerId}`.
  - Request headers: `Authorization` (required)
  - Response 200: user profile, the same fields as `GET /v2/customers/{customerId}`
  - Response 404: `user_not_found`
Only the old partner portal still calls it.

