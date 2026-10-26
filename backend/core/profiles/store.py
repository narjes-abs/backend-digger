"""Profile store (SQLite, data/db/profiles.sqlite), `resolve_settings()` and profile diff / re-index checks.

A profile is a named, complete set of values (one per schema key). The built-in `default` profile is not stored:
it always holds the current env settings and cannot be changed or deleted. The active profile is what search, the
agent and evaluation use when no profile id is given.
"""

from __future__ import annotations

import contextvars
import json
import re
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from core.config import Settings, get_settings
from core.profiles import schema as S

DEFAULT_ID = "default"
NAME_MAX = 40
_DDL = """
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, values_json TEXT NOT NULL, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
"""
_current: contextvars.ContextVar[str | None] = contextvars.ContextVar("profile_id", default=None)


class ProfileNotFound(ValueError):
    pass


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "profile"


class ProfileStore:
    def __init__(self, db_path: Path | None = None, settings: Settings | None = None) -> None:
        self.env = settings or get_settings()
        self.db_path = Path(db_path or self.env.db_dir / "profiles.sqlite")
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        with self._conn() as c:
            c.executescript(_DDL)

    def _conn(self) -> sqlite3.Connection:
        c = sqlite3.connect(self.db_path, timeout=30)
        c.row_factory = sqlite3.Row
        return c

    # ---- reading -------------------------------------------------------------------------------------------
    def _default(self) -> dict[str, Any]:
        return {"id": DEFAULT_ID, "name": "default", "values": S.settings_to_values(self.env), "updated_at": None,
                "builtin": True}

    def _row(self, r: sqlite3.Row) -> dict[str, Any]:
        base = S.settings_to_values(self.env)
        stored = json.loads(r["values_json"])
        values = S.fill_backups({**base, **{k: v for k, v in stored.items() if k in S.ALL}}, stored)
        return {"id": r["id"], "name": r["name"], "values": values,
                "updated_at": r["updated_at"], "builtin": False}

    def active_id(self) -> str:
        with self._conn() as c:
            row = c.execute("SELECT value FROM meta WHERE key='active'").fetchone()
            if row and (row[0] == DEFAULT_ID or c.execute("SELECT 1 FROM profiles WHERE id=?", (row[0],)).fetchone()):
                return row[0]
        return DEFAULT_ID

    def list(self) -> list[dict[str, Any]]:
        with self._conn() as c:
            rows = c.execute("SELECT * FROM profiles ORDER BY created_at, id").fetchall()
        active = self.active_id()
        return [{**p, "active": p["id"] == active} for p in [self._default(), *(self._row(r) for r in rows)]]

    def get(self, profile_id: str | None = None) -> dict[str, Any]:
        pid = profile_id or self.active_id()
        for p in self.list():
            if p["id"] == pid:
                return p
        raise ProfileNotFound(f"profile not found: {pid}")

    # ---- writing -------------------------------------------------------------------------------------------
    def _check_name(self, name: str, own_id: str | None = None) -> str:
        n = (name or "").strip()
        if not n:
            raise ValueError("Name is required")
        if len(n) > NAME_MAX:
            raise ValueError(f"Name is too long ({NAME_MAX} characters at most)")
        if any(p["id"] != own_id and p["name"].strip().lower() == n.lower() for p in self.list()):
            raise ValueError("Another profile has this name")
        return n

    def create(self, name: str, values: dict[str, Any] | None = None, from_id: str | None = None) -> dict[str, Any]:
        """New profile: values of `from_id` (default: the default profile) overlaid with `values`."""
        n = self._check_name(name)
        base = self.get(from_id or DEFAULT_ID)["values"]
        full = S.validate_values(values or {}, base)
        ids = {p["id"] for p in self.list()}
        pid, i = _slug(n), 2
        while pid in ids or pid in ("default", "schema", "diff"):  # reserved: they are routes of /profiles
            pid, i = f"{_slug(n)}-{i}", i + 1
        now = _now()
        with self._conn() as c:
            c.execute("INSERT INTO profiles (id, name, values_json, created_at, updated_at) VALUES (?,?,?,?,?)",
                      (pid, n, json.dumps(full), now, now))
        return self.get(pid)

    def update(self, profile_id: str, name: str | None = None, values: dict[str, Any] | None = None) -> dict[str, Any]:
        cur = self.get(profile_id)
        if cur["builtin"]:
            raise ValueError("The default profile follows the environment settings and cannot be changed; duplicate it first")
        new_name = self._check_name(name, profile_id) if name is not None else cur["name"]
        full = S.validate_values(values, cur["values"]) if values is not None else cur["values"]
        with self._conn() as c:
            c.execute("UPDATE profiles SET name=?, values_json=?, updated_at=? WHERE id=?",
                      (new_name, json.dumps(full), _now(), profile_id))
        return self.get(profile_id)

    def delete(self, profile_id: str) -> None:
        if profile_id == DEFAULT_ID:
            raise ValueError("The default profile cannot be deleted")
        self.get(profile_id)
        was_active = self.active_id() == profile_id
        with self._conn() as c:
            c.execute("DELETE FROM profiles WHERE id=?", (profile_id,))
        if was_active:
            self.activate(DEFAULT_ID)

    def activate(self, profile_id: str) -> dict[str, Any]:
        self.get(profile_id)
        with self._conn() as c:
            c.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('active', ?)", (profile_id,))
        return self.get(profile_id)

    # ---- index state ---------------------------------------------------------------------------------------
    def indexed_with(self) -> dict[str, Any]:
        """Chunk and embedding values the index was built with (recorded after an ingest run; before that: env)."""
        with self._conn() as c:
            row = c.execute("SELECT value FROM meta WHERE key='indexed_with'").fetchone()
        env = {k: v for k, v in S.settings_to_values(self.env).items() if k in S.REINDEX_KEYS}
        return {**env, **(json.loads(row[0]) if row else {})}

    def mark_indexed(self, settings: Settings) -> None:
        vals = {k: v for k, v in S.settings_to_values(settings).items() if k in S.REINDEX_KEYS}
        with self._conn() as c:
            c.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('indexed_with', ?)", (json.dumps(vals),))

    def reindex_keys(self, profile_id: str | None = None) -> list[str]:
        """Settings of the profile that differ from what the index was built with (empty = index is current)."""
        built = self.indexed_with()
        vals = self.get(profile_id)["values"]
        return [k for k in S.REINDEX_KEYS if vals.get(k) != built.get(k)]

    # ---- diff ------------------------------------------------------------------------------------------------
    def diff(self, a: str, b: str) -> list[dict[str, Any]]:
        return diff_values(self.get(a)["values"], self.get(b)["values"])


def diff_values(left: dict[str, Any], right: dict[str, Any]) -> list[dict[str, Any]]:
    """Settings whose values differ, in schema order: [{key, label, step, left, right, reindex}]."""
    out = []
    for step in S.STEPS:
        for s in step["settings"]:
            k = s["key"]
            if left.get(k) != right.get(k):
                out.append({"key": k, "label": s["label"], "step": step["id"], "left": left.get(k), "right": right.get(k),
                            "reindex": bool(s.get("reindex"))})
    return out


# ---- resolving ---------------------------------------------------------------------------------------------------

@contextmanager
def use_profile(profile_id: str | None) -> Iterator[None]:
    """Within the block `resolve_settings()` (and so `search()` called without settings, e.g. by the agent's tools)
    uses this profile instead of the active one."""
    token = _current.set(profile_id)
    try:
        yield
    finally:
        _current.reset(token)


def resolve_settings(profile_id: str | None = None, base: Settings | None = None, store: ProfileStore | None = None) -> Settings:
    """Env settings with a profile overlaid: `profile_id`, else the one set by `use_profile`, else the active one.
    When no profile database exists yet, nothing is created and the env settings are returned."""
    base = base or get_settings()
    pid = profile_id or _current.get()
    if store is None:
        path = base.db_dir / "profiles.sqlite"
        if not path.exists():
            if pid and pid != DEFAULT_ID:
                raise ProfileNotFound(f"profile not found: {pid}")
            return base
        store = ProfileStore(path, base)
    pid = pid or store.active_id()
    if pid == DEFAULT_ID:
        return base
    return S.overlay(base, store.get(pid)["values"])


def indexing_settings(base: Settings | None = None) -> Settings:
    """Settings for an ingest run: the active profile's chunking and batch values. The embedding model stays the
    one the query side uses (changing it needs a rebuilt index and query embedder, a separate step)."""
    base = base or get_settings()
    try:
        resolved = resolve_settings(None, base)
    except ValueError:
        return base
    from dataclasses import replace

    return replace(resolved, embedding_model=base.embedding_model)
