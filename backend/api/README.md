Thin web wrapper (FastAPI) around core.chat: a streaming /chat endpoint. Added after the core runs.

## Authentication (Clerk)

Every API call except `GET /health` needs `Authorization: Bearer <Clerk session token>`. `api/auth.py` verifies it
with `clerk-backend-api` (`authenticate_request`, authorized parties = `CORS_ORIGINS`) and gives two FastAPI dependencies:

- `require_user`: any signed-in user, else 401. Used by `POST /chat` and `POST /feedback`.
- `require_developer`: role `developer`, else 403 (401 when not signed in). Used by everything else: `/retrieval/*`,
  `/ingest/*`, `/eval/*`, `/logs/*`, `/vectors/*`, `/profiles/*`, `/analytics/*`, `/assistant/*`, `GET /feedback`.

The role is `public_metadata.role` of the Clerk user (`developer`; anything else or missing = `user`). It is read from
the token when a custom claim carries it, otherwise fetched with `users.get` and cached 60 s per user. If the lookup
fails the user is treated as `user`. With no `CLERK_SECRET_KEY` the server fails closed: protected routes answer 401 and
log why. CORS preflight is answered by the CORS middleware before any guard.

Chat privacy: `api/chat_privacy.py` (`redact_event`) is applied to the `/chat` stream. A `user` sees source types
only: source events and result evidence lose file names, locations and snippets, the "found in <file>" part of a match
reason and the done event's coverage list are removed, and tool_call / tool_result events are not sent. A `developer`
gets the full events.

Settings: `CLERK_SECRET_KEY` in `backend/.env` (see `.env.example`); never commit it. Tests mock the verifier
(`tests/test_auth.py`); other API tests run as a signed-in developer via an autouse fixture in `tests/conftest.py`.
