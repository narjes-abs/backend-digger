"""GET /wake: where to send the browser once a scaled-to-zero backend has started.

Cloud Run holds the request during a cold start, so when the handler runs the backend is up. The only job left is to
send the browser back to the page it came from, with `woke=1` added. That is a redirect, so the target is checked
against the allowed frontend origins (CORS_ORIGINS): anything else is refused, never redirected (no open redirect).
"""

from collections.abc import Iterable
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1", "[::1]"}
DEFAULT_PORTS = {"http": 80, "https": 443}


def _origin(scheme: str, host: str, port: int | None) -> str:
    host = f"[{host}]" if ":" in host else host
    return f"{scheme}://{host}" + (f":{port}" if port is not None and port != DEFAULT_PORTS[scheme] else "")


def _origin_of(url: str) -> str | None:
    """scheme://host[:port] of an http(s) URL, lower-cased; None for anything else or any URL that hides a host."""
    if any(c.isspace() or c == "\\" or ord(c) < 32 or ord(c) == 127 for c in url):
        return None  # browsers read a backslash as a slash, and control characters can split a header
    try:
        p = urlsplit(url)
        port = p.port
    except ValueError:
        return None
    if p.scheme.lower() not in DEFAULT_PORTS or not p.hostname:
        return None  # javascript:, data:, protocol-relative //host, relative paths
    if p.username is not None or p.password is not None or "@" in p.netloc:
        return None  # https://allowed@evil: the browser goes to the part after the @
    return _origin(p.scheme.lower(), p.hostname.lower(), port)


def _with_woke(url: str) -> str:
    p = urlsplit(url)
    query = [(k, v) for k, v in parse_qsl(p.query, keep_blank_values=True) if k != "woke"] + [("woke", "1")]
    return urlunsplit((p.scheme, p.netloc, p.path, urlencode(query), p.fragment))


def wake_target(return_url: str | None, allowed_origins: Iterable[str]) -> str | None:
    """The URL to redirect to, or None when the request must be refused (400)."""
    allowed = [o for o in (_origin_of(a) for a in allowed_origins) if o]
    if return_url is None or return_url == "":
        for o in allowed:  # no return page: the first live (non-localhost) frontend
            if urlsplit(o).hostname not in LOCAL_HOSTS:
                return _with_woke(o + "/")
        return None
    origin = _origin_of(return_url)
    if origin is None or origin not in allowed:
        return None
    return _with_woke(return_url)
