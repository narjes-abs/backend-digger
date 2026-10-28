"""Refuse cross-site writes. A web page open in the developer's browser can post to localhost without a CORS
preflight (a multipart upload is a "simple" request), so the server checks who is asking.

- A request whose `Origin` header is present and not in the allowed list is rejected (403), for every unsafe method (POST, PUT, PATCH, DELETE), so a chat post that spends model tokens is covered too.
- The upload also needs the `X-Requested-With` header when an `Origin` is present: a custom header makes the browser send a
  preflight first, and the preflight is answered only for allowed origins.
- A request with no `Origin` (curl, scripts, tests) is not a browser cross-site request and passes.
"""

import json
from collections.abc import Iterable

from starlette.types import ASGIApp, Receive, Scope, Send

SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
HEADER_REQUIRED_PATHS = ("/ingest/upload",)
CSRF_HEADER = "x-requested-with"
CSRF_VALUE = "backend-digger"


def _under(path: str, prefix: str) -> bool:
    return path == prefix or path.startswith(prefix + "/")


class OriginGuardMiddleware:
    def __init__(self, app: ASGIApp, allowed_origins: Iterable[str]):
        self.app = app
        self.allowed = {o.rstrip("/") for o in allowed_origins}

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["method"] not in SAFE_METHODS:
            headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope["headers"]}
            origin = headers.get("origin")
            if origin is not None:
                if origin.rstrip("/") not in self.allowed:
                    return await self._reject(scope, receive, send, "This origin is not allowed to change data here.")
                if any(_under(scope["path"], p) for p in HEADER_REQUIRED_PATHS) and headers.get(CSRF_HEADER) != CSRF_VALUE:
                    return await self._reject(scope, receive, send, f"Send the header {CSRF_HEADER}: {CSRF_VALUE} with uploads.")
        await self.app(scope, receive, send)

    @staticmethod
    async def _reject(scope: Scope, receive: Receive, send: Send, detail: str) -> None:
        body = json.dumps({"detail": detail}).encode()
        await send({"type": "http.response.start", "status": 403,
                    "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
        await send({"type": "http.response.body", "body": body})
