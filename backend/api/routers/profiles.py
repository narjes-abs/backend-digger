"""Pipeline profiles: the settings schema, profile CRUD, activate, diff and the re-index check."""

from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from core.config import get_settings
from core.profiles import ProfileNotFound, ProfileStore, pipeline_schema

router = APIRouter(prefix="/profiles", tags=["profiles"])


class ProfileCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    values: dict[str, Any] = Field(default_factory=dict)
    from_id: str | None = None  # copy the values of this profile first (duplicate)


class ProfileUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=80)
    values: dict[str, Any] | None = None


def _store() -> ProfileStore:
    return ProfileStore()


def _out(store: ProfileStore, p: dict[str, Any]) -> dict[str, Any]:
    reindex = store.reindex_keys(p["id"])
    return {**p, "active": p["id"] == store.active_id(), "needs_reindex": bool(reindex), "reindex_keys": reindex}


def _missing(exc: ProfileNotFound) -> HTTPException:
    return HTTPException(404, str(exc))


@router.get("/schema")
def profiles_schema() -> dict[str, Any]:
    return pipeline_schema(get_settings())


@router.get("")
def profiles_list() -> list[dict[str, Any]]:
    store = _store()
    return [_out(store, p) for p in store.list()]


@router.get("/diff")
def profiles_diff(a: str = Query(min_length=1), b: str = Query(min_length=1)) -> dict[str, Any]:
    try:
        return {"a": a, "b": b, "diff": _store().diff(a, b)}
    except ProfileNotFound as exc:
        raise _missing(exc) from None


@router.get("/{profile_id}")
def profiles_get(profile_id: str) -> dict[str, Any]:
    store = _store()
    try:
        return _out(store, store.get(profile_id))
    except ProfileNotFound as exc:
        raise _missing(exc) from None


@router.post("", status_code=201)
def profiles_create(body: ProfileCreate) -> dict[str, Any]:
    store = _store()
    try:
        return _out(store, store.create(body.name, body.values, body.from_id))
    except ProfileNotFound as exc:
        raise _missing(exc) from None


@router.put("/{profile_id}")
def profiles_update(profile_id: str, body: ProfileUpdate) -> dict[str, Any]:
    store = _store()
    try:
        return _out(store, store.update(profile_id, body.name, body.values))
    except ProfileNotFound as exc:
        raise _missing(exc) from None


@router.delete("/{profile_id}")
def profiles_delete(profile_id: str) -> dict[str, str]:
    try:
        _store().delete(profile_id)
    except ProfileNotFound as exc:
        raise _missing(exc) from None
    return {"deleted": profile_id}


@router.post("/{profile_id}/activate")
def profiles_activate(profile_id: str) -> dict[str, Any]:
    store = _store()
    try:
        return _out(store, store.activate(profile_id))
    except ProfileNotFound as exc:
        raise _missing(exc) from None
