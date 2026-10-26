"""The console map: pages, tabs and highlightable targets of the developer console, as the frontend describes them.

The frontend writes `frontend/src/features/dev-console/assistant/console-map.json`; it is read at request time (so a
rebuilt map is picked up without a restart) and may be missing, in which case only the built-in module list is used.
Tolerant shape: `{"modules": [{"id", "label", "route", "tabs": [{"id", "label", "query", "targets": [...]}],
"targets": [{"id", "label", "description", "params"}]}]}`; unknown fields are ignored. A target's optional `params` are
the route query parameters needed to see it (e.g. `{"tab": "runs", "run": "latest"}` for a tile that only exists in an
opened run); they are added to the route the assistant navigates to.
"""

import json
import re
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit

from core.config import REPO_DIR

MAP_PATH = "frontend/src/features/dev-console/assistant/console-map.json"
BUILTIN_MODULES = ("overview", "ingest", "pipeline", "testlab", "evaluation", "vectors", "reports", "logs", "diagrams")


def load_console_map(root: Path | None = None) -> dict[str, Any]:
    try:
        data = json.loads((Path(root or REPO_DIR) / MAP_PATH).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _route(module: dict[str, Any], tab: dict[str, Any] | None, params: dict[str, Any] | None = None) -> str:
    base = str(module.get("route") or module.get("id"))
    if tab and tab.get("route"):
        path = str(tab["route"])
        return _with_params(path if path.startswith("/") else f"/dev/{path}", {str(k): str(v) for k, v in (params or {}).items()})
    query: dict[str, Any] = {}
    if tab:
        query = dict(tab.get("query") or ({"tab": tab["id"]} if tab.get("id") else {}))
    query.update(params or {})
    path = base if base.startswith("/") else f"/dev/{base}"
    return path + (f"?{urlencode({k: str(v) for k, v in query.items()})}" if query else "")


def _target_params(target: dict[str, Any]) -> dict[str, str]:
    raw = target.get("params")
    return {str(k): str(v) for k, v in raw.items() if isinstance(v, str | int | float)} if isinstance(raw, dict) else {}


def _with_params(route: str, params: dict[str, str]) -> str:
    """`route` with `params` merged into its query (existing keys are overridden)."""
    if not params:
        return route
    parts = urlsplit(route)
    query = dict(parse_qsl(parts.query))
    query.update(params)
    return f"{parts.path}?{urlencode(query)}"


def modules(cmap: dict[str, Any]) -> list[dict[str, Any]]:
    """The map's modules; the frontend names the id `module`, older maps `id` (both are accepted)."""
    mods = [{**m, "id": m.get("id") or m.get("module")} for m in cmap.get("modules", [])
            if isinstance(m, dict) and (m.get("id") or m.get("module"))]
    return mods or [{"id": m, "label": m.capitalize(), "route": m} for m in BUILTIN_MODULES]


def find_module(cmap: dict[str, Any], name: str) -> dict[str, Any] | None:
    key = name.strip().lower()
    return next((m for m in modules(cmap) if key in (str(m["id"]).lower(), str(m.get("route", "")).lower(), str(m.get("label", "")).lower())), None)


def find_tab(module: dict[str, Any], name: str) -> dict[str, Any] | None:
    key = name.strip().lower()
    return next((t for t in module.get("tabs", []) if isinstance(t, dict) and key in (str(t.get("id", "")).lower(), str(t.get("label", "")).lower())), None)


def all_targets(cmap: dict[str, Any]) -> list[dict[str, Any]]:
    """Every target with where it lives: {id, label, description, module, tab, route}."""
    out = []
    for m in modules(cmap):
        groups = [(None, m.get("targets", []))] + [(t, t.get("targets", [])) for t in m.get("tabs", []) if isinstance(t, dict)]
        for tab, targets in groups:
            for t in targets or []:
                if isinstance(t, dict) and t.get("id"):
                    out.append({"id": str(t["id"]), "label": t.get("label") or str(t["id"]), "description": t.get("description", ""),
                                "module": m["id"], "tab": tab.get("id") if tab else None,
                                "params": _target_params(t), "route": _route(m, tab, _target_params(t))})
    return out


def search_map(cmap: dict[str, Any], query: str, limit: int = 6) -> list[dict[str, Any]]:
    """Pages, tabs and targets that match the words of `query` (label and id weigh more than the description)."""
    words = _words(query)
    if not words:
        return []
    items: list[dict[str, Any]] = []
    for m in modules(cmap):
        items.append({"kind": "page", "module": m["id"], "tab": None, "label": m.get("label", m["id"]), "id": m["id"],
                      "description": m.get("description", ""), "route": _route(m, None), "page_label": m.get("label", m["id"])})
        for t in m.get("tabs", []):
            if isinstance(t, dict) and t.get("id"):
                items.append({"kind": "tab", "module": m["id"], "tab": t["id"], "label": f"{m.get('label', m['id'])} > {t.get('label', t['id'])}",
                              "id": t["id"], "description": t.get("description", ""), "route": _route(m, t),
                              "page_label": f"{m.get('label', m['id'])} > {t.get('label', t['id'])}"})
    labels = {(m["id"], None): str(m.get("label", m["id"])) for m in modules(cmap)}
    for m in modules(cmap):
        labels.update({(m["id"], t.get("id")): f"{m.get('label', m['id'])} > {t.get('label', t.get('id'))}"
                       for t in m.get("tabs", []) if isinstance(t, dict)})
    items += [{"kind": "target", "module": t["module"], "tab": t["tab"], "label": t["label"], "id": t["id"],
               "description": t["description"], "route": t["route"], "params": t["params"], "page_label": labels.get((t["module"], t["tab"]), t["module"])}
              for t in all_targets(cmap)]
    scored = []
    for it in items:
        head = set(_words(f"{it['label']} {it['id']}"))
        desc = set(_words(str(it["description"])))
        score = sum(2 for w in words if w in head) + sum(1 for w in words if w in desc and w not in head)
        if score:
            scored.append((score + (0.5 if it["kind"] == "target" else 0), it))
    scored.sort(key=lambda x: -x[0])  # stable: equal scores keep the map's order
    return [{**it, "score": sc, **({"target_id": it["id"]} if it["kind"] == "target" else {})} for sc, it in scored[:limit]]


STOPWORDS = frozenset(["the", "and", "for", "you", "can", "please", "how", "what", "where", "which", "does", "did", "are", "was", "with", "from", "that", "this", "these", "those", "show", "find", "see", "open", "take", "page", "tab", "screen", "about", "into", "onto", "have", "has", "need", "want", "look", "check", "there", "here", "let", "tell", "give"])
MIN_SCORE = 2.0  # at least one word of the question in the label or id
MARGIN = 1.0  # the best match must beat the second by this much, else it is a tie to resolve or an ambiguity


def _words(text: str) -> list[str]:
    """Lower-case words of at least 3 letters, without filler words and with a trailing plural 's' removed."""
    out = []
    for w in re.findall(r"[a-z0-9]+", text.lower()):
        if len(w) > 2 and w not in STOPWORDS:
            out.append(w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w)
    return out


def pick_match(matches: list[dict[str, Any]], here_module: str | None = None, here_tab: str | None = None) -> dict[str, Any] | None:
    """The one match to act on, or None when it is ambiguous. Confident = score >= MIN_SCORE and ahead of the second by
    MARGIN. Ties within the margin resolve to the one on the page the developer is on, else to the first in map order
    when they are all in the same module (one place on the console); matches in different modules stay ambiguous."""
    if not matches or float(matches[0].get("score", 0)) < MIN_SCORE:
        return None
    top = float(matches[0]["score"])
    close = [m for m in matches if top - float(m.get("score", 0)) < MARGIN]
    if len(close) == 1:
        return close[0]
    here = [m for m in close if m.get("module") == here_module and m.get("tab") in (None, here_tab)]
    if here:
        return here[0]
    return close[0] if len({m.get("module") for m in close}) == 1 else None


def on_page(match: dict[str, Any], here_module: str | None, here_tab: str | None, here_route: str | None = None) -> bool:
    """Is the match already on screen (same module, same tab when it lives on a tab, and the route params it needs,
    such as an opened run, present in the current route)?"""
    if not (match.get("module") == here_module and match.get("tab") in (None, here_tab)):
        return False
    needed = {k for k in (match.get("params") or {}) if k != "tab"}
    return needed <= {k for k, _ in parse_qsl(urlsplit(here_route or "").query)}
