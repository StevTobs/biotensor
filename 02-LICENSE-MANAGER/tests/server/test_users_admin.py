"""User management in the admin console (BT-06.01.03). Synthetic data only (example.com, "Sample")."""
from __future__ import annotations

import uuid
from datetime import timedelta

import pytest
from sqlalchemy import func, select

from bt_license_server.models import AuditLog, EmailOutbox, User
from bt_license_server.services import privacy

from ..conftest import PASSWORD, Device

USERS = "/v1/admin/users"


def _uid(api, email: str) -> str:
    with api.ctx.db.session() as s:
        return str(s.execute(select(User.id).where(User.email == email)).scalar_one())


def _actions(api, uid: str) -> list[str]:
    with api.ctx.db.session() as s:
        rows = s.execute(select(AuditLog).where(AuditLog.target_id == uid, AuditLog.action.like("account.admin_%"))
                         .order_by(AuditLog.id)).scalars()
        return [a.action for a in rows]


def _outbox(api, email: str) -> int:
    with api.ctx.db.session() as s:
        return s.execute(select(func.count()).select_from(EmailOutbox).where(EmailOutbox.to_addr == email)).scalar_one()


def test_list_search_and_detail(api):
    email = api.register(organization="Sample Shrimp Farm")
    unverified = api.register(verify=False)
    api.staff("bt_admin")  # staff are not customers: never listed here
    api.admin_login("bt_sales")
    body = api.c.get(USERS).json()
    assert body["total"] == 2 and {i["email"] for i in body["items"]} == {email, unverified}
    assert api.c.get(USERS, params={"q": "Shrimp"}).json()["items"][0]["email"] == email  # by organization
    assert api.c.get(USERS, params={"verified": "false"}).json()["items"][0]["email"] == unverified
    assert api.c.get(USERS, params={"q": "%"}).json()["total"] == 0
    d = api.c.get(f"{USERS}/{_uid(api, email)}").json()
    assert d["organizations"][0]["name"] == "Sample Shrimp Farm" and d["organizations"][0]["role"] == "org_owner"
    assert d["email_verified"] is True and d["status"] == "active" and "active_sessions" in d
    assert "password" not in str(d).lower() and "mfa" not in str(d).lower()


@pytest.mark.parametrize("params", [{"status": "x"}, {"sort": "password_hash"}, {"verified": "maybe"}, {"limit": 0}])
def test_bad_list_params(api, params):
    api.admin_login("bt_admin")
    assert api.c.get(USERS, params=params).status_code == 400


def test_staff_and_unknown_users_are_404(api):
    staff_email, _ = api.staff("bt_admin")
    api.admin_login("bt_admin")
    assert api.c.get(f"{USERS}/{_uid(api, staff_email)}").status_code == 404
    assert api.c.get(f"{USERS}/{uuid.uuid4()}").status_code == 404
    assert api.c.get(f"{USERS}/nope").status_code == 404


def test_lock_ends_sessions_and_blocks_sign_in_until_unlocked(api):
    email, auth = api.user()
    lic = api.trial(auth)
    api.activate(auth, lic["license_id"], Device())
    uid = _uid(api, email)
    csrf = api.admin_login("bt_support")
    assert api.c.post(f"{USERS}/{uid}/lock", headers=csrf, json={"reason": " "}).status_code == 400
    r = api.c.post(f"{USERS}/{uid}/lock", headers=csrf, json={"reason": "sample: suspicious sign-ins"})
    assert r.status_code == 200 and r.json()["status"] == "locked"
    assert api.c.get("/v1/me", headers=auth).status_code == 401  # signed out everywhere
    assert api.c.post("/v1/auth/token", json={"email": email, "password": PASSWORD}).status_code == 401
    # locking again is harmless: no second audit record
    api.c.post(f"{USERS}/{uid}/lock", headers=csrf, json={"reason": "again"})
    r = api.c.post(f"{USERS}/{uid}/unlock", headers=csrf, json={"reason": "sample: verified by phone"})
    assert r.json()["status"] == "active"
    assert api.c.post("/v1/auth/token", json={"email": email, "password": PASSWORD}).status_code == 200
    assert _actions(api, uid) == ["account.admin_lock", "account.admin_unlock"]


def test_unlock_clears_failed_sign_in_lock(api):
    email = api.register()
    uid = _uid(api, email)
    with api.ctx.db.session() as s:  # state after LOGIN_LOCK_AFTER failed sign-ins (the rate limit stops a loop sooner)
        s.get(User, uuid.UUID(uid)).locked_until = api.ctx.now() + timedelta(minutes=15)
    assert api.c.post("/v1/auth/token", json={"email": email, "password": PASSWORD}).status_code == 403
    csrf = api.admin_login("bt_admin")
    assert api.c.get(f"{USERS}/{uid}").json()["login_locked_until"] is not None
    assert api.c.post(f"{USERS}/{uid}/unlock", headers=csrf, json={}).json()["login_locked_until"] is None
    assert api.c.post("/v1/auth/token", json={"email": email, "password": PASSWORD}).status_code == 200


def test_sign_out_everywhere(api):
    email, auth = api.user()
    uid = _uid(api, email)
    csrf = api.admin_login("bt_admin")
    assert api.c.post(f"{USERS}/{uid}/sessions/revoke", headers=csrf).json()["sessions_revoked"] >= 2
    assert api.c.get("/v1/me", headers=auth).status_code == 401
    assert api.c.post(f"{USERS}/{uid}/sessions/revoke", headers=csrf).json()["sessions_revoked"] == 0


def test_verification_and_reset_emails(api):
    unverified = api.register(verify=False)
    verified = api.register()
    csrf = api.admin_login("bt_support")
    before = _outbox(api, unverified)
    assert api.c.post(f"{USERS}/{_uid(api, unverified)}/verification-email", headers=csrf).status_code == 202
    assert _outbox(api, unverified) == before + 1
    assert api.c.post(f"{USERS}/{_uid(api, verified)}/verification-email", headers=csrf).status_code == 409
    assert api.c.post(f"{USERS}/{_uid(api, verified)}/password-reset", headers=csrf).status_code == 202
    token = api.outbox_token(verified)
    assert api.c.post("/v1/accounts/password-reset/confirm",
                      json={"token": token, "new_password": "another-sample-pass"}).status_code == 204


def test_email_actions_are_rate_limited(api):
    unverified = api.register(verify=False)
    uid = _uid(api, unverified)
    csrf = api.admin_login("bt_admin")
    codes = [api.c.post(f"{USERS}/{uid}/verification-email", headers=csrf).status_code for _ in range(6)]
    assert codes[:5] == [202] * 5 and codes[5] == 429


def test_role_matrix_and_auth(api):
    email = api.register()
    uid = _uid(api, email)
    sales = api.admin_login("bt_sales")
    assert api.c.get(f"{USERS}/{uid}").status_code == 200
    for path, body in (("lock", {"reason": "x"}), ("unlock", {}), ("sessions/revoke", None),
                       ("verification-email", None), ("password-reset", None)):
        assert api.c.post(f"{USERS}/{uid}/{path}", headers=sales, json=body).status_code == 403, path
    csrf = api.admin_login("bt_admin")
    assert api.c.post(f"{USERS}/{uid}/lock", json={"reason": "x"}).status_code == 403  # no CSRF
    api.c.cookies.clear()
    assert api.c.get(USERS).status_code == 401
    assert api.c.post(f"{USERS}/{uid}/lock", headers=csrf, json={"reason": "x"}).status_code == 401
    assert api.c.get(USERS, headers=api.login(email)).status_code == 401


def test_closed_account_is_hidden_and_read_only(api):
    email = api.register(organization="Sample Closed Co")
    uid = _uid(api, email)
    with api.ctx.db.session() as s:
        privacy.close_account(api.ctx, s, email, reason="sample")
    csrf = api.admin_login("bt_admin")
    d = api.c.get(f"{USERS}/{uid}").json()
    assert d["status"] == "closed" and d["email"] is None and d["name"] is None and d["phone"] is None
    assert email not in api.c.get(USERS).text
    assert api.c.get(USERS, params={"q": email}).json()["total"] == 0
    for path, body in (("lock", {"reason": "x"}), ("unlock", {}), ("sessions/revoke", None),
                       ("verification-email", None), ("password-reset", None)):
        assert api.c.post(f"{USERS}/{uid}/{path}", headers=csrf, json=body).status_code == 409, path
