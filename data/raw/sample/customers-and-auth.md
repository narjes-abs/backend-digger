# Acme Shop: Customers and authentication

Owner team: **Identity** (channel #identity).

## Authentication

- `POST /v2/auth/login` with email and password returns an access token (15 minutes) and a refresh token (30 days).
- `POST /v2/auth/refresh` exchanges a refresh token for a new access token.
- `POST /v2/auth/logout` revokes the refresh token.
- Send the access token as `Authorization: Bearer <token>` on every call except login, refresh and guest checkout.
- Mobile apps store tokens in the system keychain; web uses an HTTP-only cookie.

## Customers

- `POST /v2/customers` registers a customer.
- `GET /v2/customers/{customerId}` returns the profile and default address.
- `PATCH /v2/customers/{customerId}` updates name, phone or default address.
- `GET /v2/customers/{customerId}/addresses` lists saved addresses.

## Deprecated

`GET /v1/users/{id}` is deprecated since 2026-03 and will be removed in 2027-01. Use `GET /v2/customers/{customerId}`.
Only the old partner portal still calls it.
