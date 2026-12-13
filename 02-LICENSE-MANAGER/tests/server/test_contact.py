"""Phone and LINE ID at registration, GET/PATCH /v1/me, admin view, export (OpenAPI 0.4.0). Synthetic data only."""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select

from bt_license_server.models import AuditLog, User
from bt_license_server.services.privacy import close_account, export_user, run_retention

from ..conftest import PASSWORD


def _body(email=None, **extra):
    return {"email": email or f"user-{uuid.uuid4().hex[:8]}@example.com", "password": PASSWORD, "name": "Sample User",
            "organization": "Sample Org", "accept_terms_version": "2026-12-13-review-3", **extra}


def _register(api, **extra):
    body = _body(**extra)
    r = api.c.post("/v1/accounts", json=body)
    return body["email"], r


def _verified_login(api, **extra):
    email, r = _register(api, **extra)
    assert r.status_code == 202, r.text
    assert api.c.post("/v1/accounts/verify-email", json={"token": api.outbox_token(email)}).status_code == 204
    return email, api.login(email)


@pytest.fixture
def require_phone(ctx):
    object.__setattr__(ctx.settings, "register_require_phone", True)
    yield
    object.__setattr__(ctx.settings, "register_require_phone", False)


@pytest.mark.parametrize(("raw", "stored"), [
    ("081-234-5678", "+66812345678"),
    ("02 123 4567", "+6621234567"),
    ("+66 81 234 5678", "+66812345678"),
    ("+1 415 555 0100", "+14155550100"),
])
def test_phone_normalised_to_e164_and_returned(api, raw, stored):
    _, auth = _verified_login(api, phone=raw, line_id="Sample.Line_1")
    me = api.c.get("/v1/me", headers=auth).json()
    assert me["phone"] == stored and me["line_id"] == "sample.line_1"


@pytest.mark.parametrize(("raw", "why"), [
    ("0812", "too short"), ("0" * 21, "too long"), ("081-234-567a", "letter"), ("08+12345678", "plus inside"),
    ("12345678901", "no 0 or +"), ("+0812345678", "E.164 cannot start +0"), ("0812345678901", "too many digits"),
])
def test_bad_phone_is_400_naming_the_field(api, raw, why):
    _, r = _register(api, phone=raw)
    assert r.status_code == 400, why
    assert r.json()["code"] == "BT-LIC-0400" and r.json()["detail"].startswith("phone"), r.json()


@pytest.mark.parametrize("raw", ["", "a" * 51, "@" + "a" * 51, "bad id", "ไทย", "x@y", "@@abc", "@"])
def test_bad_line_id_is_400_naming_the_field(api, raw):
    _, r = _register(api, phone="0812345678", line_id=raw)
    assert r.status_code == 400 and r.json()["detail"].startswith("line_id"), r.json()


def test_line_id_optional(api):
    _, auth = _verified_login(api, phone="0812345678")
    assert api.c.get("/v1/me", headers=auth).json()["line_id"] is None


def test_phone_optional_until_server_requires_it(api):
    _, auth = _verified_login(api)  # the website before 0.4.0 does not send phone: must keep working
    assert api.c.get("/v1/me", headers=auth).json()["phone"] is None


def test_phone_required_when_enabled(api, require_phone):
    _, r = _register(api)
    assert r.status_code == 400 and r.json()["detail"].startswith("phone"), r.json()
    _, r = _register(api, phone="0812345678")
    assert r.status_code == 202


def test_duplicate_registration_still_202_and_does_not_change_contact(api, require_phone):
    email, auth = _verified_login(api, phone="0812345678")
    _, r = _register(api, email=email, phone="0899999999", line_id="attacker")
    assert r.status_code == 202
    me = api.c.get("/v1/me", headers=auth).json()
    assert me["phone"] == "+66812345678" and me["line_id"] is None


def test_older_account_without_phone_signs_in_and_reads_me(api, ctx):
    email = api.register()  # registered without phone, like accounts made before 0.4.0
    with api.ctx.db.session() as s:
        assert s.execute(select(User.phone).where(User.email == email)).scalar_one() is None
    object.__setattr__(ctx.settings, "register_require_phone", True)  # then the server starts requiring it
    auth = api.login(email)
    assert api.c.get("/v1/me", headers=auth).json()["phone"] is None
    r = api.c.post("/v1/auth/session", json={"email": email, "password": PASSWORD})
    assert r.status_code == 200 and r.json()["phone"] is None
    assert api.c.get("/v1/auth/session").json()["phone"] is None


def test_patch_me_updates_contact_and_audits_field_names_only(api):
    _, auth = _verified_login(api, phone="0812345678")
    r = api.c.patch("/v1/me", headers=auth, json={"phone": "+66 89 999 9999", "line_id": "New_ID", "name": " New Name "})
    assert r.status_code == 200, r.text
    assert r.json()["changed"] == ["line_id", "name", "phone"]
    assert (r.json()["phone"], r.json()["line_id"], r.json()["name"]) == ("+66899999999", "new_id", "New Name")
    with api.ctx.db.session() as s:
        row = s.execute(select(AuditLog).where(AuditLog.action == "account.profile_update")).scalar_one()
        assert row.detail == {"fields": ["line_id", "name", "phone"]} and "+66899999999" not in str(row.detail)
    r = api.c.patch("/v1/me", headers=auth, json={"line_id": None})
    assert r.status_code == 200 and r.json()["line_id"] is None
    r = api.c.patch("/v1/me", headers=auth, json={"phone": "+66899999999"})
    assert r.json()["changed"] == []


@pytest.mark.parametrize("body", [{"phone": None}, {"phone": "abc"}, {"name": None}, {"email": "x@example.com"},
                                  {"status": "active"}, {"line_id": "bad id"}])
def test_patch_me_rejects_bad_or_unknown_fields(api, body):
    _, auth = _verified_login(api, phone="0812345678")
    r = api.c.patch("/v1/me", headers=auth, json=body)
    assert r.status_code == 400, (body, r.text)


def test_patch_me_with_cookie_needs_csrf(api):
    email, _ = _verified_login(api, phone="0812345678")
    r = api.c.post("/v1/auth/session", json={"email": email, "password": PASSWORD})
    csrf = r.json()["csrf_token"]
    assert api.c.patch("/v1/me", json={"line_id": "abc"}).status_code == 403
    r = api.c.patch("/v1/me", headers={"X-CSRF-Token": csrf}, json={"line_id": "abc"})
    assert r.status_code == 200 and r.json()["line_id"] == "abc"


def test_patch_me_requires_sign_in(api):
    assert api.c.patch("/v1/me", json={"line_id": "abc"}).status_code == 401


def test_admin_customers_show_contact(api):
    email, _ = _verified_login(api, phone="0812345678", line_id="sample_line")
    csrf = api.admin_login("bt_support")
    r = api.c.get("/v1/admin/customers", params={"q": email}, headers=csrf)
    member = r.json()["items"][0]["members"][0]
    assert member["phone"] == "+66812345678" and member["line_id"] == "sample_line"


def test_export_and_anonymise_cover_contact(api):
    email, _ = _verified_login(api, phone="0812345678", line_id="sample_line")
    with api.ctx.db.session() as s:
        data = export_user(api.ctx, s, email)
    assert data["account"]["phone"] == "+66812345678" and data["account"]["line_id"] == "sample_line"
    with api.ctx.db.session() as s:
        close_account(api.ctx, s, email, reason="sample")
    api.travel(91)
    with api.ctx.db.session() as s:
        run_retention(api.ctx, s)
    with api.ctx.db.session() as s:
        u = s.execute(select(User).where(User.status == "deleted")).scalar_one()
        assert u.phone is None and u.line_id is None


def test_line_id_may_start_with_at(api):
    _, auth = _verified_login(api, phone="0812345678", line_id="@BioTensor")
    assert api.c.get("/v1/me", headers=auth).json()["line_id"] == "@biotensor"


@pytest.mark.parametrize("org", [None, "", "   ", "x" * 201])
def test_organization_required(api, org):
    body = _body(phone="0812345678")
    if org is None:
        body.pop("organization")
    else:
        body["organization"] = org
    r = api.c.post("/v1/accounts", json=body)
    assert r.status_code == 400 and r.json()["detail"].startswith("organization"), r.json()


def test_me_returns_organization_name(api):
    _, auth = _verified_login(api, phone="0812345678")
    assert api.c.get("/v1/me", headers=auth).json()["organization"] == "Sample Org"


@pytest.mark.parametrize("q", ["0812345678", "081-234-5678", "+66812345678", "5678"])
def test_admin_search_by_phone(api, q):
    email, _ = _verified_login(api, phone="0812345678")
    _verified_login(api, phone="0899999999")
    csrf = api.admin_login("bt_support")
    items = api.c.get("/v1/admin/customers", params={"q": q}, headers=csrf).json()["items"]
    assert [m["email"] for i in items for m in i["members"]] == [email]


def test_phone_and_line_id_never_logged(api, caplog):
    caplog.set_level("DEBUG")
    _, auth = _verified_login(api, phone="0812345678", line_id="secret_line")
    api.c.patch("/v1/me", headers=auth, json={"phone": "0899999999"})
    api.c.post("/v1/accounts", json=_body(phone="bad-phone-1234"))
    text = caplog.text + " ".join(str(r.__dict__) for r in caplog.records)
    for value in ("812345678", "899999999", "secret_line", "bad-phone"):
        assert value not in text


def test_mask_phone():
    from bt_license_server.contact import mask_phone
    assert mask_phone("+66812345678") == "+66****5678" and mask_phone(None) is None
