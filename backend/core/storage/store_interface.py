"""Generic CRUD protocol shared by the stores. Plain data in and out; no knowledge of callers."""

from collections.abc import Sequence
from typing import Any, Protocol


class Store(Protocol):
    """Create/upsert, read by id, update, delete, query, plus batch variants.

    `key` is a record id (or a tuple of key parts for composite keys); `data` is a plain dict.
    """

    def upsert(self, collection: str, data: dict[str, Any]) -> None: ...

    def get(self, collection: str, key: Any) -> dict[str, Any] | None: ...

    def update(self, collection: str, key: Any, changes: dict[str, Any]) -> bool: ...

    def delete(self, collection: str, key: Any) -> bool: ...

    def query(
        self,
        collection: str,
        where: dict[str, Any] | None = None,
        order_by: str | None = None,
        limit: int | None = None,
    ) -> list[dict[str, Any]]: ...

    def batch_upsert(
        self, collection: str, items: Sequence[dict[str, Any]]
    ) -> None: ...

    def batch_delete(self, collection: str, keys: Sequence[Any]) -> int: ...
