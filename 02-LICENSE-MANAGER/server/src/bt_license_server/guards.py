"""Cross-cutting request guards: audit log, rate limiting, idempotency, replay protection."""
from __future__ import annotations

import hashlib
import json
import uuid
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import errors, policy
from .context import AppContext
from .errors import ProblemError
from .models import AuditLog, IdempotencyRecord, RateLimitBucket, UsedNonce
from .request_context import current_request_id


def audit(session: Session, action: str, target_type: str, target_id: Any, *, actor: uuid.UUID | None = None,
          ip: str | None = None, request_id: str | None = None, **detail: Any) -> None:
    """Append an audit record (BT-03.01.14). Never put secrets in `detail`."""
    session.add(AuditLog(action=action, target_type=target_type, target_id=str(target_id), actor_user_id=actor,
                         actor_ip=ip, request_id=request_id or current_request_id.get(),
                         detail=json.loads(json.dumps(detail, default=str))))


def rate_limit(ctx: AppContext, name: str, key: str) -> None:
    """Fixed-window counter in the database, so limits hold across processes and restarts (BT-03.01.33).

    Uses its own committed transaction: a request that later fails must still count (brute force).
    Call it before opening the request's own write transaction.
    """
    if not ctx.settings.rate_limits_enabled:
        return
    limit, window = policy.RATE_LIMITS[name]
    now = ctx.now()
    window_no = int(now.timestamp() // window.total_seconds())
    bucket = f"{name}:{window_no}:{hashlib.sha256(key.encode()).hexdigest()[:32]}"
    with ctx.db.session() as session:
        dialect = postgresql if ctx.db.is_postgres else sqlite
        stmt = dialect.insert(RateLimitBucket).values(bucket=bucket, count=1, expires_at=now + window)
        stmt = stmt.on_conflict_do_update(index_elements=["bucket"], set_={"count": RateLimitBucket.count + 1})
        session.execute(stmt)
        count = session.execute(select(RateLimitBucket.count).where(RateLimitBucket.bucket == bucket)).scalar_one()
    if count > limit:
        retry = int(window.total_seconds() - (now.timestamp() % window.total_seconds())) + 1
        raise ProblemError(errors.RATE_LIMITED, headers={"Retry-After": str(retry)})


def request_fingerprint(payload: Any) -> bytes:
    return hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode()).digest()


def idempotency_lookup(session: Session, scope: str, key: uuid.UUID, payload: Any) -> tuple[int, dict] | None:
    rec = session.get(IdempotencyRecord, (scope, key))
    if rec is None:
        return None
    if rec.request_hash != request_fingerprint(payload):
        raise ProblemError(errors.IDEMPOTENCY_MISMATCH)
    return rec.response_status, rec.response_body


def idempotency_store(session: Session, scope: str, key: uuid.UUID, payload: Any, status: int, body: dict) -> None:
    session.add(IdempotencyRecord(scope=scope, key=key, request_hash=request_fingerprint(payload),
                                  response_status=status, response_body=body))


def consume_nonce(ctx: AppContext, session: Session, nonce: str) -> None:
    """Each signed device request carries a nonce that can be used once (replay protection)."""
    if not nonce or len(nonce) < 16 or len(nonce) > 64:
        raise ProblemError(errors.REPLAY_DETECTED)
    try:
        with session.begin_nested():
            session.add(UsedNonce(nonce=nonce, expires_at=ctx.now() + policy.DEVICE_REQUEST_MAX_SKEW * 2))
            session.flush()
    except IntegrityError as exc:
        raise ProblemError(errors.REPLAY_DETECTED) from exc


def purge_expired(ctx: AppContext, session: Session) -> dict[str, int]:
    """Housekeeping for short-lived rows. Safe to run any time (cron or CLI)."""
    now = ctx.now()
    out = {}
    out["nonces"] = session.execute(delete(UsedNonce).where(UsedNonce.expires_at < now)).rowcount
    out["rate_limits"] = session.execute(delete(RateLimitBucket).where(RateLimitBucket.expires_at < now)).rowcount
    out["idempotency"] = session.execute(
        delete(IdempotencyRecord).where(IdempotencyRecord.created_at < now - policy.IDEMPOTENCY_TTL)).rowcount
    return out

