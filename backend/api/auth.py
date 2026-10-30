"""Clerk authentication: who is asking and what role they have. Used as FastAPI dependencies on the routes.

- `require_user`: any signed-in user (valid Clerk session token in `Authorization: Bearer <token>`), else 401.
- `require_developer`: role "developer", else 403 (401 first when not signed in).
- The role is `public_metadata["role"]` of the Clerk user ("developer" or "user"). Anyone can create an account, but an account with no role is "pending": it gets 403 on every
  protected route until the owner approves it (the owner sets `public_metadata.role` in the Clerk dashboard). A failed Clerk lookup also counts as pending (no access). Session tokens do
  not carry it unless the Clerk dashboard adds it as a custom claim, so it is read from the token payload when present
  and otherwise fetched with the Clerk backend API and cached for ROLE_TTL_S seconds.
- No `CLERK_SECRET_KEY` configured: fail closed (401 plus a log line), never open.
- CORS preflight (OPTIONS) is answered by the CORS middleware before any route; `/health` has no guard.
"""

import logging
import threading
import time
from dataclasses import dataclass
from typing import Any

import httpx
from fastapi import HTTPException, Request

from core.config import get_settings

log = logging.getLogger("backend_digger.auth")

ROLE_TTL_S = 60.0
ROLES = ("user", "developer")
DEFAULT_ROLE = "pending"  # no role set, or it cannot be read (Clerk down, unknown value): no access

_meta_cache: dict[str, tuple[float, dict[str, Any]]] = {}  # user id -> (expires at, public metadata)
_cache_lock = threading.Lock()


@dataclass(frozen=True)
class AuthUser:
    user_id: str
    role: str

    @property
    def is_developer(self) -> bool:
        return self.role == "developer"


def clear_role_cache() -> None:
    with _cache_lock:
        _meta_cache.clear()


def verify_token(headers: dict[str, str], secret_key: str, authorized_parties: list[str]) -> dict[str, Any] | None:
    """The token payload when the request carries a valid Clerk session token, else None. Tests replace this function."""
    from clerk_backend_api import Clerk
    from clerk_backend_api.security.types import AuthenticateRequestOptions

    try:
        state = Clerk(bearer_auth=secret_key).authenticate_request(
            httpx.Request("GET", "http://localhost/", headers=headers),
            AuthenticateRequestOptions(authorized_parties=authorized_parties or None))
    except Exception as exc:  # noqa: BLE001  a verifier failure is "not signed in", never a 500
        log.warning("token verification failed (%s)", type(exc).__name__)
        return None
    return state.payload if state.is_signed_in and state.payload else None


def fetch_meta(user_id: str, secret_key: str) -> dict[str, Any] | None:
    """The Clerk user's public metadata, or None when the user cannot be read. Tests replace this function."""
    from clerk_backend_api import Clerk

    try:
        with Clerk(bearer_auth=secret_key) as clerk:
            user = clerk.users.get(user_id=user_id)
    except Exception as exc:  # noqa: BLE001
        log.warning("could not read the Clerk user (%s)", type(exc).__name__)
        return None
    meta = getattr(user, "public_metadata", None)
    return dict(meta) if isinstance(meta, dict) else {}


def _meta(user_id: str, secret_key: str) -> dict[str, Any]:
    """Public metadata, cached for ROLE_TTL_S (a failed lookup is cached too, so a Clerk outage is not hammered)."""
    now = time.monotonic()
    with _cache_lock:
        hit = _meta_cache.get(user_id)
        if hit and hit[0] > now:
            return hit[1]
    meta = fetch_meta(user_id, secret_key) or {}
    with _cache_lock:
        _meta_cache[user_id] = (now + ROLE_TTL_S, meta)
    return meta


def _role_from_payload(payload: dict[str, Any]) -> str | None:
    for container in (payload, payload.get("public_metadata"), payload.get("metadata")):
        if isinstance(container, dict) and container.get("role") in ROLES:
            return container["role"]
    return None


def resolve_role(payload: dict[str, Any], secret_key: str) -> str:
    """Token claim first, then the cached Clerk lookup; no role or anything unknown is "pending"."""
    if role := _role_from_payload(payload):
        return role
    user_id = str(payload.get("sub") or "")
    if not user_id:
        return DEFAULT_ROLE
    role = _meta(user_id, secret_key).get("role")
    return role if role in ROLES else DEFAULT_ROLE


def current_user(request: Request) -> AuthUser:
    """401 unless the request carries a valid Clerk session token. The result is kept on `request.state.auth_user`."""
    cached = getattr(request.state, "auth_user", None)
    if cached is not None:
        return cached
    settings = get_settings()
    if not settings.clerk_secret_key:
        log.error("CLERK_SECRET_KEY is not set: refusing every protected request (set it in backend/.env)")
        raise HTTPException(401, "Sign-in is not configured on the server.")
    header = request.headers.get("authorization", "")
    if not header.lower().startswith("bearer ") or not header[7:].strip():
        raise HTTPException(401, "Sign in to continue.", headers={"WWW-Authenticate": "Bearer"})
    payload = verify_token({"authorization": header, "origin": request.headers.get("origin", "")},
                           settings.clerk_secret_key, list(settings.allowed_origins))
    if not payload:
        raise HTTPException(401, "Your session is not valid. Sign in again.", headers={"WWW-Authenticate": "Bearer"})
    user = AuthUser(user_id=str(payload.get("sub") or ""), role=resolve_role(payload, settings.clerk_secret_key))
    request.state.auth_user = user
    return user


def _approved(request: Request) -> AuthUser:
    user = current_user(request)
    if user.role not in ROLES:
        raise HTTPException(403, "Your account is waiting for the owner to approve it.")
    return user


def require_user(request: Request) -> AuthUser:
    """Signed in and approved (role user or developer), else 401 / 403 (OPTIONS passes: a preflight carries no token)."""
    if request.method == "OPTIONS":
        return AuthUser("", DEFAULT_ROLE)
    return _approved(request)


def require_developer(request: Request) -> AuthUser:
    """Signed in and role "developer", else 403."""
    if request.method == "OPTIONS":
        return AuthUser("", DEFAULT_ROLE)
    user = _approved(request)
    if not user.is_developer:
        raise HTTPException(403, "This needs the developer role.")
    return user

