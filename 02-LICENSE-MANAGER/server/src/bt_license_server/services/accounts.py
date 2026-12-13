"""Accounts, email verification and authentication (BT-03.01.01–03)."""
from __future__ import annotations

import base64
import hashlib
import hmac
import uuid
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .. import errors, policy
from ..context import AppContext
from ..errors import ProblemError
from ..guards import audit
from ..models import AuthSession, Membership, OneTimeToken, Organization, StaffRole, User
from ..security import hash_password, needs_rehash, new_token, token_hash, totp_step, verify_password

# Website pages that read ?token= and call the API (BT-02 builds them; BT-03.01.50).
VERIFY_PAGE = "/account/verify/"
RESET_PAGE = "/account/reset/"


def normalize_email(email: str) -> str:
    return email.strip().lower()


def web_link(ctx: AppContext, page: str, token: str) -> str:
    return f"{ctx.settings.public_base_url}{page}?token={token}"


def check_password_policy(password: str) -> None:
    if len(password) < policy.PASSWORD_MIN_LENGTH:
        raise ProblemError(errors.VALIDATION, f"Password must be at least {policy.PASSWORD_MIN_LENGTH} characters")
    if len(password) > 256:
        raise ProblemError(errors.VALIDATION, "Password is too long")


def _issue_one_time(ctx: AppContext, session: Session, user: User, purpose: str) -> str:
    token = new_token()
    ttl = policy.VERIFY_EMAIL_TTL if purpose == "verify_email" else policy.RESET_PASSWORD_TTL
    session.add(OneTimeToken(token_hash=token_hash(token), user_id=user.id, purpose=purpose, expires_at=ctx.now() + ttl))
    return token


def _send_verification(ctx: AppContext, session: Session, user: User) -> None:
    token = _issue_one_time(ctx, session, user, "verify_email")
    link = web_link(ctx, VERIFY_PAGE, token)
    ctx.mailer.send(session, user.email, "ยืนยันอีเมล BIOTENSOR / Verify your BIOTENSOR email",
                    f"เปิดลิงก์นี้ภายใน 24 ชั่วโมงเพื่อยืนยันอีเมล / Open within 24 hours:\n{link}\n")


def register(ctx: AppContext, session: Session, *, email: str, password: str, name: str, organization: str | None,
             accept_terms_version: str, marketing_opt_in: bool, ip: str | None,
             phone: str | None = None, line_id: str | None = None) -> None:
    """BT-03.01.01. Always succeeds from the caller's view (202) so the response does not reveal existing accounts.

    The new account is PENDING_VERIFICATION (status 'active', email_verified_at NULL): it cannot sign in, get a
    licence or a download until the email is verified. Only allow-listed fields reach here (schemas.RegisterRequest);
    status, roles, verification and licences are always set by the server. Spec: docs/USER_REGISTRATION_SPEC.md.
    """
    check_password_policy(password)
    email_n = normalize_email(email)
    password_hash = hash_password(password)  # hashed on every path: equal cost, so timing does not reveal existing emails
    existing = session.execute(select(User).where(User.email == email_n)).scalar_one_or_none()
    if existing is None:
        try:
            _create_account(ctx, session, email_n, password_hash, name, organization, accept_terms_version,
                            marketing_opt_in, ip, phone, line_id)
            return
        except IntegrityError:
            # A concurrent request created this email between our SELECT and INSERT. The unique constraint
            # kept one account; answer this caller exactly like any other duplicate instead of failing.
            session.rollback()
            existing = session.execute(select(User).where(User.email == email_n)).scalar_one_or_none()
            if existing is None:
                raise
    if existing.email_verified_at is None and existing.status == "active":
        _send_verification(ctx, session, existing)
    audit(session, "account.register_existing", "user", existing.id, ip=ip)


def _create_account(ctx: AppContext, session: Session, email_n: str, password_hash: str, name: str,
                    organization: str | None, accept_terms_version: str, marketing_opt_in: bool, ip: str | None,
                    phone: str | None = None, line_id: str | None = None) -> None:
    user = User(email=email_n, password_hash=password_hash, name=name.strip(), phone=phone, line_id=line_id,
                accepted_terms_version=accept_terms_version, marketing_opt_in=marketing_opt_in)
    org = Organization(name=(organization or name).strip()[:200])
    session.add_all([user, org])
    session.flush()  # raises IntegrityError here if the email was taken concurrently
    session.add(Membership(user_id=user.id, organization_id=org.id, role="org_owner"))
    _send_verification(ctx, session, user)
    audit(session, "account.register", "user", user.id, actor=user.id, ip=ip, organization_id=str(org.id))


def _use_one_time(ctx: AppContext, session: Session, token: str, purpose: str) -> OneTimeToken:
    # Conditional update = single use even under concurrent requests.
    row = session.execute(
        update(OneTimeToken)
        .where(OneTimeToken.token_hash == token_hash(token), OneTimeToken.purpose == purpose,
               OneTimeToken.used_at.is_(None), OneTimeToken.expires_at > ctx.now())
        .values(used_at=ctx.now())
        .returning(OneTimeToken.user_id)
    ).first()
    if row is None:
        # Tell the page why, so it can say "already verified" or offer a new link. The token itself is a
        # 256-bit secret, so this reveals nothing to someone who does not already hold it.
        old = session.execute(select(OneTimeToken.used_at, OneTimeToken.expires_at)
                              .where(OneTimeToken.token_hash == token_hash(token), OneTimeToken.purpose == purpose)).first()
        if old is None:
            raise ProblemError(errors.TOKEN_INVALID)
        raise ProblemError(errors.TOKEN_USED if old.used_at is not None else errors.TOKEN_EXPIRED)
    return session.get(OneTimeToken, token_hash(token))


def verify_email(ctx: AppContext, session: Session, token: str) -> None:
    ott = _use_one_time(ctx, session, token, "verify_email")
    user = session.get(User, ott.user_id)
    if user.email_verified_at is None:
        user.email_verified_at = ctx.now()
    audit(session, "account.verify_email", "user", user.id, actor=user.id)


def request_password_reset(ctx: AppContext, session: Session, email: str) -> None:
    user = session.execute(select(User).where(User.email == normalize_email(email))).scalar_one_or_none()
    if user is None or user.status != "active":
        return
    token = _issue_one_time(ctx, session, user, "reset_password")
    ctx.mailer.send(session, user.email, "ตั้งรหัสผ่านใหม่ BIOTENSOR / Reset your password",
                    f"ลิงก์ใช้ได้ 30 นาที / Valid for 30 minutes:\n{web_link(ctx, RESET_PAGE, token)}\n")


def reset_password(ctx: AppContext, session: Session, token: str, new_password: str) -> None:
    check_password_policy(new_password)
    ott = _use_one_time(ctx, session, token, "reset_password")
    user = session.get(User, ott.user_id)
    user.password_hash = hash_password(new_password)
    user.failed_logins, user.locked_until = 0, None
    # Sign out everywhere.
    session.execute(update(AuthSession).where(AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None))
                    .values(revoked_at=ctx.now()))
    audit(session, "account.reset_password", "user", user.id, actor=user.id)


def _record_failed_login(ctx: AppContext, user_id: uuid.UUID, ip: str | None) -> None:
    """Separate committed transaction so failures count even though the request fails."""
    with ctx.db.session() as s:
        user = s.get(User, user_id)
        user.failed_logins += 1
        if user.failed_logins >= policy.LOGIN_LOCK_AFTER:
            user.locked_until = ctx.now() + policy.LOGIN_LOCK_FOR
            user.failed_logins = 0
            audit(s, "account.locked", "user", user.id, ip=ip)
        audit(s, "account.login_failed", "user", user.id, ip=ip)


def authenticate(ctx: AppContext, session: Session, email: str, password: str, ip: str | None) -> User:
    user = session.execute(select(User).where(User.email == normalize_email(email))).scalar_one_or_none()
    ok = verify_password(user.password_hash if user else None, password)
    if user is None or user.status != "active":
        raise ProblemError(errors.AUTH_FAILED)
    if user.locked_until is not None and user.locked_until > ctx.now():
        raise ProblemError(errors.ACCOUNT_LOCKED, "Too many failed attempts, try again later")
    if not ok:
        uid = user.id  # read before rollback: touching an expired object would open a new transaction
        session.rollback()  # release the request transaction before the separate counter transaction
        _record_failed_login(ctx, uid, ip)
        raise ProblemError(errors.AUTH_FAILED)
    if user.failed_logins:
        user.failed_logins = 0
    if needs_rehash(user.password_hash):
        user.password_hash = hash_password(password)
    return user


@dataclass
class TokenPair:
    access_token: str
    refresh_token: str
    expires_in: int


def _new_session(ctx: AppContext, session: Session, user_id: uuid.UUID, kind: str, family: uuid.UUID | None = None) -> str:
    token = new_token()
    ttl = {"access": policy.ACCESS_TOKEN_TTL, "refresh": policy.REFRESH_TOKEN_TTL, "admin": policy.ADMIN_SESSION_TTL}[kind]
    session.add(AuthSession(token_hash=token_hash(token), kind=kind, user_id=user_id, family_id=family or uuid.uuid4(),
                            expires_at=ctx.now() + ttl))
    return token


def issue_tokens(ctx: AppContext, session: Session, user: User, family: uuid.UUID | None = None) -> TokenPair:
    family = family or uuid.uuid4()
    return TokenPair(_new_session(ctx, session, user.id, "access", family),
                     _new_session(ctx, session, user.id, "refresh", family),
                     int(policy.ACCESS_TOKEN_TTL.total_seconds()))


def login(ctx: AppContext, session: Session, email: str, password: str, ip: str | None) -> TokenPair:
    user = authenticate(ctx, session, email, password, ip)
    if user.email_verified_at is None:
        raise ProblemError(errors.EMAIL_NOT_VERIFIED)
    audit(session, "account.login", "user", user.id, actor=user.id, ip=ip)
    return issue_tokens(ctx, session, user)


def refresh_tokens(ctx: AppContext, session: Session, refresh_token: str) -> TokenPair:
    """Rotate the refresh token. Re-use of an old refresh token revokes the whole chain (theft signal)."""
    row = session.execute(select(AuthSession).where(AuthSession.token_hash == token_hash(refresh_token),
                                                    AuthSession.kind == "refresh")).scalar_one_or_none()
    if row is None or row.expires_at <= ctx.now():
        raise ProblemError(errors.AUTH_REQUIRED)
    if row.revoked_at is not None:
        session.execute(update(AuthSession).where(AuthSession.family_id == row.family_id, AuthSession.revoked_at.is_(None))
                        .values(revoked_at=ctx.now()))
        audit(session, "account.refresh_reuse", "user", row.user_id)
        # Commit the revocation, then fail.
        session.commit()
        raise ProblemError(errors.AUTH_REQUIRED)
    row.revoked_at = ctx.now()
    user = session.get(User, row.user_id)
    if user.status != "active":
        raise ProblemError(errors.AUTH_REQUIRED)
    return issue_tokens(ctx, session, user, family=row.family_id)


def logout(ctx: AppContext, session: Session, token: str) -> None:
    row = session.execute(select(AuthSession).where(AuthSession.token_hash == token_hash(token))).scalar_one_or_none()
    if row is not None:
        session.execute(update(AuthSession).where(AuthSession.family_id == row.family_id, AuthSession.revoked_at.is_(None))
                        .values(revoked_at=ctx.now()))


def session_user(ctx: AppContext, session: Session, token: str, kinds: tuple[str, ...]) -> tuple[User, AuthSession]:
    row = session.execute(select(AuthSession).where(AuthSession.token_hash == token_hash(token))).scalar_one_or_none()
    now = ctx.now()
    if row is None or row.kind not in kinds or row.revoked_at is not None or row.expires_at <= now:
        raise ProblemError(errors.AUTH_REQUIRED)
    idle = {"admin": policy.ADMIN_SESSION_IDLE, "web": policy.WEB_SESSION_IDLE}.get(row.kind)
    if idle is not None and row.last_used_at is not None and now - row.last_used_at > idle:
        row.revoked_at = now
        session.commit()
        raise ProblemError(errors.AUTH_REQUIRED, "Session expired after inactivity")
    user = session.get(User, row.user_id)
    if user is None or user.status != "active":
        raise ProblemError(errors.AUTH_REQUIRED)
    row.last_used_at = now
    return user, row


def staff_roles(session: Session, user_id: uuid.UUID) -> set[str]:
    return set(session.execute(select(StaffRole.role).where(StaffRole.user_id == user_id)).scalars())


def admin_login(ctx: AppContext, session: Session, email: str, password: str, totp: str, ip: str | None) -> tuple[str, str, User]:
    """Staff only, MFA required. Returns (session token for the cookie, CSRF token for the header, user)."""
    user = authenticate(ctx, session, email, password, ip)
    if not staff_roles(session, user.id) or user.mfa_secret_enc is None:
        raise ProblemError(errors.AUTH_FAILED)
    step = totp_step(ctx.cipher.decrypt(user.mfa_secret_enc), totp, at=ctx.now().timestamp())
    if step is None or (user.mfa_last_step is not None and step <= user.mfa_last_step):
        uid = user.id
        session.rollback()
        _record_failed_login(ctx, uid, ip)
        raise ProblemError(errors.AUTH_FAILED)
    user.mfa_last_step = step
    token = new_token()
    csrf = new_token(24)
    session.add(AuthSession(token_hash=token_hash(token), kind="admin", user_id=user.id, csrf_hash=token_hash(csrf),
                            expires_at=ctx.now() + policy.ADMIN_SESSION_TTL, last_used_at=ctx.now()))
    audit(session, "admin.login", "user", user.id, actor=user.id, ip=ip)
    return token, csrf, user


def user_org_ids(session: Session, user_id: uuid.UUID, roles: tuple[str, ...] | None = None) -> list[uuid.UUID]:
    q = select(Membership.organization_id).where(Membership.user_id == user_id)
    if roles:
        q = q.where(Membership.role.in_(roles))
    return list(session.execute(q).scalars())


# ------------------------------------------------------------------ website session (BT-03.01.50)


def web_csrf(session_token: str) -> str:
    """CSRF token derived from the HttpOnly session token: stable for the session, unknowable without the cookie."""
    mac = hmac.new(session_token.encode(), b"bt-web-csrf-v1", hashlib.sha256).digest()
    return base64.urlsafe_b64encode(mac).rstrip(b"=").decode()


def check_web_csrf(session_token: str, header: str) -> None:
    if not header or not hmac.compare_digest(web_csrf(session_token), header):
        raise ProblemError(errors.CSRF_FAILED)


def web_login(ctx: AppContext, session: Session, email: str, password: str, ip: str | None) -> tuple[str, User]:
    """Same checks as /v1/auth/token; the session token goes into an HttpOnly cookie, never to page scripts."""
    user = authenticate(ctx, session, email, password, ip)
    if user.email_verified_at is None:
        raise ProblemError(errors.EMAIL_NOT_VERIFIED)
    token = new_token()
    now = ctx.now()
    session.add(AuthSession(token_hash=token_hash(token), kind="web", user_id=user.id,
                            expires_at=now + policy.WEB_SESSION_TTL, last_used_at=now))
    audit(session, "account.login", "user", user.id, actor=user.id, ip=ip, via="web")
    return token, user


def update_profile(session: Session, user: User, fields: dict[str, Any], *, ip: str | None) -> list[str]:
    """PATCH /v1/me. `fields` holds only what the caller sent (already validated and normalised)."""
    if "phone" in fields and fields["phone"] is None:
        raise ProblemError(errors.VALIDATION, "phone: cannot be removed, send a new number instead")
    if ("name" in fields and fields["name"] is None) or ("marketing_opt_in" in fields and fields["marketing_opt_in"] is None):
        raise ProblemError(errors.VALIDATION, "name / marketing_opt_in: null is not allowed")
    if "name" in fields:
        fields["name"] = fields["name"].strip()
    changed = sorted(k for k, v in fields.items() if getattr(user, k) != v)
    for k in changed:
        setattr(user, k, fields[k])
    if changed:  # field names only: the values are personal data
        audit(session, "account.profile_update", "user", user.id, actor=user.id, ip=ip, fields=changed)
    return changed


def primary_org_name(session: Session, user_id: uuid.UUID) -> str | None:
    """Name of the organisation the person registered with (the one they own; else the first membership)."""
    rows = session.execute(select(Organization.name, Membership.role).join(
        Membership, Membership.organization_id == Organization.id).where(Membership.user_id == user_id)
        .order_by(Organization.created_at)).all()
    owned = [r.name for r in rows if r.role == "org_owner"]
    return (owned or [r.name for r in rows] or [None])[0]
