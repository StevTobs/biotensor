"""Request helpers: context, client IP, authentication and role checks."""
from __future__ import annotations

import hmac
import uuid

from fastapi import Request
from sqlalchemy.orm import Session

from .. import errors
from ..context import AppContext
from ..errors import ProblemError
from ..models import AuthSession, User
from ..security import token_hash
from ..services import accounts

ADMIN_COOKIE = "bt_admin"
WEB_COOKIE = "bt_session"  # website sign-in (BT-03.01.50): HttpOnly, Secure, SameSite=Strict, set by the server
CSRF_HEADER = "x-csrf-token"
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


def ctx_of(request: Request) -> AppContext:
    return request.app.state.ctx


def client_ip(request: Request) -> str | None:
    """Trust X-Forwarded-For only for the configured number of proxies (Caddy in front = 1)."""
    hops = ctx_of(request).settings.trusted_proxy_count
    if hops > 0:
        forwarded = [p.strip() for p in request.headers.get("x-forwarded-for", "").split(",") if p.strip()]
        if len(forwarded) >= hops:
            return forwarded[-hops][:45]
    return request.client.host if request.client else None


def request_id(request: Request) -> str | None:
    return getattr(request.state, "request_id", None)


def bearer_token(request: Request) -> str:
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token or len(token) > 128:
        raise ProblemError(errors.AUTH_REQUIRED, headers={"WWW-Authenticate": "Bearer"})
    return token.strip()


def web_session_token(request: Request) -> str | None:
    token = request.cookies.get(WEB_COOKIE)
    return token if token and len(token) <= 128 else None


def current_user(ctx: AppContext, session: Session, request: Request) -> User:
    """Desktop apps send `Authorization: Bearer`; the website sends its HttpOnly cookie + X-CSRF-Token."""
    if "authorization" not in request.headers:
        token = web_session_token(request)
        if token is not None:
            if request.method not in SAFE_METHODS:
                accounts.check_web_csrf(token, request.headers.get(CSRF_HEADER, ""))
            user, _ = accounts.session_user(ctx, session, token, ("web",))
            return user
    user, _ = accounts.session_user(ctx, session, bearer_token(request), ("access",))
    return user


def current_staff(ctx: AppContext, session: Session, request: Request, allowed: set[str]) -> tuple[User, set[str]]:
    """Admin dashboard: HttpOnly session cookie + CSRF header on every state-changing request."""
    token = request.cookies.get(ADMIN_COOKIE)
    if not token or len(token) > 128:
        raise ProblemError(errors.AUTH_REQUIRED)
    user, row = accounts.session_user(ctx, session, token, ("admin",))
    if request.method not in SAFE_METHODS:
        check_csrf(row, request.headers.get(CSRF_HEADER, ""))
    roles = accounts.staff_roles(session, user.id)
    if not roles:
        raise ProblemError(errors.FORBIDDEN)
    if allowed and not roles & allowed:
        raise ProblemError(errors.FORBIDDEN, "Your role cannot do this")
    return user, roles


def check_csrf(row: AuthSession, header: str) -> None:
    if not header or row.csrf_hash is None or not hmac.compare_digest(token_hash(header), row.csrf_hash):
        raise ProblemError(errors.CSRF_FAILED)


def parse_uuid(value: str, what: str = "id") -> uuid.UUID:
    try:
        return uuid.UUID(value)
    except ValueError as exc:
        raise ProblemError(errors.NOT_FOUND, f"{what} not found") from exc
