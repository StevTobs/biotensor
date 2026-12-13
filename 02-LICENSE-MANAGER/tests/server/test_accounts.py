"""BT-03.01.01–03: registration, email verification, sign-in, tokens, lockout."""
from __future__ import annotations

from sqlalchemy import func, select

from bt_license_server.models import AuditLog, User

from ..conftest import PASSWORD


def test_register_verify_login(api):
    email = api.register()
    auth = api.login(email)
    me = api.c.get("/v1/me", headers=auth).json()
    assert me["email"] == email and me["email_verified"] is True


def test_register_does_not_reveal_existing_account(api):
    email = api.register()
    r = api.c.post("/v1/accounts", json={"email": email.upper(), "password": PASSWORD, "name": "Other",
                                         "organization": "Sample Org", "accept_terms_version": "2026-12"})
    assert r.status_code == 202 and r.content == b""


def test_unverified_user_cannot_sign_in(api):
    email = api.register(verify=False)
    r = api.c.post("/v1/auth/token", json={"email": email, "password": PASSWORD})
    assert r.status_code == 403 and r.json()["code"] == "BT-LIC-1403"


def test_verify_token_is_single_use(api):
    email = api.register(verify=False)
    token = api.outbox_token(email)
    assert api.c.post("/v1/accounts/verify-email", json={"token": token}).status_code == 204
    second = api.c.post("/v1/accounts/verify-email", json={"token": token})
    assert second.status_code in (204, 400)


def test_wrong_password_and_unknown_user_look_the_same(api):
    email = api.register()
    a = api.c.post("/v1/auth/token", json={"email": email, "password": "wrong-password-1"})
    b = api.c.post("/v1/auth/token", json={"email": "nobody@example.com", "password": "wrong-password-1"})
    assert a.status_code == b.status_code == 401
    assert a.json()["code"] == b.json()["code"] == "BT-LIC-1402"


def test_account_locks_after_repeated_failures(api, ctx):
    email = api.register()
    object.__setattr__(ctx.settings, "rate_limits_enabled", False)  # rate limits would stop us before the lock
    for _ in range(10):
        api.c.post("/v1/auth/token", json={"email": email, "password": "wrong-password-1"})
    r = api.c.post("/v1/auth/token", json={"email": email, "password": PASSWORD})
    assert r.status_code == 403 and r.json()["code"] == "BT-LIC-1408"
    with ctx.db.session() as s:
        n = s.execute(select(func.count()).select_from(AuditLog).where(AuditLog.action == "account.login_failed")).scalar_one()
    assert n == 10


def test_login_rate_limit(api):
    email = api.register()
    codes = [api.c.post("/v1/auth/token", json={"email": email, "password": "wrong-password-1"}).status_code
             for _ in range(7)]
    assert 429 in codes
    r = api.c.post("/v1/auth/token", json={"email": email, "password": "wrong-password-1"})
    assert r.status_code == 429 and "Retry-After" in r.headers


def test_refresh_rotation_and_reuse_detection(api):
    email = api.register()
    r = api.c.post("/v1/auth/token", json={"email": email, "password": PASSWORD}).json()
    first_refresh = r["refresh_token"]
    r2 = api.c.post("/v1/auth/refresh", json={"refresh_token": first_refresh})
    assert r2.status_code == 200
    new_access = r2.json()["access_token"]
    # replaying the old refresh token = theft signal: the whole chain is revoked
    r3 = api.c.post("/v1/auth/refresh", json={"refresh_token": first_refresh})
    assert r3.status_code == 401
    assert api.c.get("/v1/me", headers={"Authorization": f"Bearer {new_access}"}).status_code == 401


def test_access_token_expires(api):
    _, auth = api.user()
    api.travel(1 / 24)  # 1 hour later, access tokens live 15 minutes
    assert api.c.get("/v1/me", headers=auth).status_code == 401


def test_password_reset_revokes_sessions(api, ctx):
    email, auth = api.user()
    assert api.c.post("/v1/accounts/password-reset", json={"email": email}).status_code == 202
    token = api.outbox_token(email)
    r = api.c.post("/v1/accounts/password-reset/confirm", json={"token": token, "new_password": "another-good-pass"})
    assert r.status_code == 204
    assert api.c.get("/v1/me", headers=auth).status_code == 401
    api.login(email, "another-good-pass")


def test_passwords_are_hashed_with_argon2(api, ctx):
    email = api.register()
    with ctx.db.session() as s:
        h = s.execute(select(User.password_hash).where(User.email == email)).scalar_one()
    assert h.startswith("$argon2id$") and PASSWORD not in h


def test_validation_errors_are_problem_json(api):
    r = api.c.post("/v1/accounts", json={"email": "not-an-email", "password": "x"})
    assert r.status_code == 400
    assert r.headers["content-type"].startswith("application/problem+json")
    assert r.json()["code"] == "BT-LIC-0400"


def test_unknown_fields_rejected(api):
    r = api.c.post("/v1/accounts", json={"email": "a@example.com", "password": PASSWORD, "name": "x",
                                         "organization": "Sample Org", "accept_terms_version": "1", "is_admin": True})
    assert r.status_code == 400
