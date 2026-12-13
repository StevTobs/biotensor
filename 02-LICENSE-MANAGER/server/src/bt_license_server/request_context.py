"""Per-request values available to services without passing them through every call (audit request id)."""
from __future__ import annotations

from contextvars import ContextVar

current_request_id: ContextVar[str | None] = ContextVar("bt_request_id", default=None)
