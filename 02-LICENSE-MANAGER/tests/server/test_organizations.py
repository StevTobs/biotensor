"""Organization management in the admin console (BT-06.01.02). Synthetic data only (example.com, "Sample")."""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select

from bt_license_server.models import AuditLog, Membership, User
from bt_license_server.services import privacy

ORGS = "/v1/admin/organizations"


def _uid(api, email: str) -> str:
    with api.ctx.db.session() as s:
        return str(s.execute(select(User.id).where(User.email == email)).scalar_one())


def _create(api, csrf, owner: str, name: str = "Sample Sales-led Co", key: str | None = None, **extra):
    return api.c.post(ORGS, headers={**csrf, "Idempotency-Key": key or str(uuid.uuid4())},
                      json={"name": name, "owner_email": owner, **extra})


def _audit(api, org: str) -> list[str]:
    with api.ctx.db.session() as s:
        return [a.action for a in s.execute(select(AuditLog).where(AuditLog.target_id == org)
                                            .order_by(AuditLog.id)).scalars()]


def _roles(detail: dict) -> dict[str, str]:
    return {m["email"]: m["role"] for m in detail["members"]}


def test_create_organization_for_existing_account(api):
    owner = api.register(organization="Owner Home Org")
    csrf = api.admin_login("bt_sales")
    r = _create(api, csrf, owner.upper(), name="  Sample Farm Group  ", notes="from trade fair (sample)")
    assert r.status_code == 201, r.text
    d = r.json()
    assert d["name"] == "Sample Farm Group" and _roles(d) == {owner: "org_owner"} and d["version"] == 1
    assert d["notes"] == "from trade fair (sample)"
    assert _audit(api, d["organization_id"]) == ["organization.create"]
    # the owner now sees both organizations
    me = api.c.get("/v1/me", headers=api.login(owner)).json()
    assert d["organization_id"] in me["organizations"]


def test_create_is_idempotent_and_needs_key(api):
    owner = api.register()
    csrf = api.admin_login("bt_admin")
    key = str(uuid.uuid4())
    a, b = _create(api, csrf, owner, key=key), _create(api, csrf, owner, key=key)
    assert a.status_code == b.status_code == 201 and a.json()["organization_id"] == b.json()["organization_id"]
    assert _create(api, csrf, owner, name="Other", key=key).status_code == 422
    r = api.c.post(ORGS, headers=csrf, json={"name": "X", "owner_email": owner})
    assert r.status_code == 400 and "Idempotency-Key" in r.json()["detail"]


def test_create_refuses_unknown_or_closed_owner(api):
    csrf = api.admin_login("bt_admin")
    r = _create(api, csrf, "nobody@example.com")
    assert r.status_code == 404 and "register" in r.json()["detail"]
    closed = api.register()
    with api.ctx.db.session() as s:
        privacy.close_account(api.ctx, s, closed, reason="sample")
    assert _create(api, csrf, closed).status_code == 409


@pytest.mark.parametrize("body", [
    {"name": "", "owner_email": "a@example.com"}, {"name": " ", "owner_email": "a@example.com"},
    {"name": "x" * 201, "owner_email": "a@example.com"}, {"name": "X", "owner_email": "not-an-email"},
    {"name": "X"}, {"owner_email": "a@example.com"}, {"name": "X", "owner_email": "a@example.com", "role": "x"},
    {"name": "X\nY", "owner_email": "a@example.com"}, {"name": "X", "owner_email": "a@example.com", "notes": "x" * 2001},
])
def test_create_validation(api, body):
    csrf = api.admin_login("bt_admin")
    r = api.c.post(ORGS, headers={**csrf, "Idempotency-Key": str(uuid.uuid4())}, json=body)
    assert r.status_code == 400 and r.json()["code"] == "BT-LIC-0400", body


def test_member_lifecycle_add_role_transfer_remove(api):
    owner, member = api.register(), api.register()
    csrf = api.admin_login("bt_admin")
    org = _create(api, csrf, owner).json()
    oid = org["organization_id"]
    r = api.c.post(f"{ORGS}/{oid}/members", headers=csrf, json={"version": 1, "email": member})
    assert r.status_code == 201 and _roles(r.json())[member] == "org_member" and r.json()["version"] == 2
    assert api.c.post(f"{ORGS}/{oid}/members", headers=csrf,
                      json={"version": 2, "email": member}).status_code == 409  # already a member
    mid = _uid(api, member)
    d = api.c.patch(f"{ORGS}/{oid}/members/{mid}", headers=csrf, json={"version": 2, "role": "org_admin"}).json()
    assert _roles(d)[member] == "org_admin" and d["version"] == 3
    d = api.c.post(f"{ORGS}/{oid}/owner", headers=csrf, json={"version": 3, "user_id": mid}).json()
    assert _roles(d) == {owner: "org_admin", member: "org_owner"} and d["version"] == 4
    # the new owner cannot be removed or demoted; the old owner can
    assert api.c.delete(f"{ORGS}/{oid}/members/{mid}", headers=csrf, params={"version": 4}).status_code == 409
    assert api.c.patch(f"{ORGS}/{oid}/members/{mid}", headers=csrf,
                       json={"version": 4, "role": "org_member"}).status_code == 409
    d = api.c.delete(f"{ORGS}/{oid}/members/{_uid(api, owner)}", headers=csrf, params={"version": 4}).json()
    assert _roles(d) == {member: "org_owner"} and d["version"] == 5
    assert _audit(api, oid) == ["organization.create", "organization.member_add", "organization.member_role",
                                "organization.owner_transfer", "organization.member_remove"]


def test_member_can_use_the_organizations_licence_and_loses_it_when_removed(api):
    owner, member = api.register(), api.register()
    oauth = api.login(owner)
    lic = api.trial(oauth)
    oid = api.org_id(oauth)
    csrf = api.admin_login("bt_admin")
    v = api.c.get(f"/v1/admin/customers/{oid}").json()["version"]
    assert api.c.post(f"{ORGS}/{oid}/members", headers=csrf, json={"version": v, "email": member}).status_code == 201
    mauth = api.login(member)
    assert lic["license_id"] in [x["license_id"] for x in api.c.get("/v1/me/licenses", headers=mauth).json()]
    api.c.delete(f"{ORGS}/{oid}/members/{_uid(api, member)}", headers=csrf, params={"version": v + 1})
    assert api.c.get("/v1/me/licenses", headers=mauth).json() == []


def test_stale_version_is_409_and_nothing_changes(api):
    owner, member = api.register(), api.register()
    csrf = api.admin_login("bt_admin")
    oid = _create(api, csrf, owner).json()["organization_id"]
    api.c.patch(f"/v1/admin/customers/{oid}", headers=csrf, json={"version": 1, "notes": "someone else"})
    r = api.c.post(f"{ORGS}/{oid}/members", headers=csrf, json={"version": 1, "email": member})
    assert r.status_code == 409 and r.json()["code"] == "BT-LIC-4429"
    with api.ctx.db.session() as s:
        assert len(s.execute(select(Membership).where(Membership.organization_id == uuid.UUID(oid))).all()) == 1


def test_role_matrix_and_auth(api):
    owner, member = api.register(), api.register()
    csrf = api.admin_login("bt_admin")
    oid = _create(api, csrf, owner).json()["organization_id"]
    oid_member = api.c.post(f"{ORGS}/{oid}/members", headers=csrf, json={"version": 1, "email": member}).json()
    mid = _uid(api, member)
    support = api.admin_login("bt_support")
    assert _create(api, support, owner).status_code == 403
    assert api.c.post(f"{ORGS}/{oid}/members", headers=support, json={"version": 2, "email": owner}).status_code == 403
    assert api.c.delete(f"{ORGS}/{oid}/members/{mid}", headers=support, params={"version": 2}).status_code == 403
    sales = api.admin_login("bt_sales")
    assert api.c.post(f"{ORGS}/{oid}/owner", headers=sales, json={"version": 2, "user_id": mid}).status_code == 403
    assert api.c.patch(f"{ORGS}/{oid}/members/{mid}", headers=sales,
                       json={"version": 2, "role": "org_admin"}).status_code == 200
    assert api.c.post(f"{ORGS}/{oid}/members", json={"version": 3, "email": owner}).status_code == 403  # no CSRF
    api.c.cookies.clear()
    assert api.c.post(f"{ORGS}/{oid}/members", headers=sales, json={"version": 3, "email": owner}).status_code == 401
    customer_auth = api.login(owner)
    assert api.c.post(ORGS, headers={**customer_auth, "Idempotency-Key": str(uuid.uuid4())},
                      json={"name": "X", "owner_email": owner}).status_code == 401
    assert oid_member["version"] == 2


def test_unknown_ids_and_closed_member(api):
    owner, leaver = api.register(), api.register()
    csrf = api.admin_login("bt_admin")
    oid = _create(api, csrf, owner).json()["organization_id"]
    assert api.c.post(f"{ORGS}/{uuid.uuid4()}/members", headers=csrf, json={"version": 1, "email": owner}).status_code == 404
    assert api.c.patch(f"{ORGS}/{oid}/members/{uuid.uuid4()}", headers=csrf,
                       json={"version": 1, "role": "org_admin"}).status_code == 404
    assert api.c.delete(f"{ORGS}/{oid}/members/not-a-uuid", headers=csrf, params={"version": 1}).status_code == 404
    assert api.c.delete(f"{ORGS}/{oid}/members/{uuid.uuid4()}", headers=csrf).status_code == 400  # version missing
    api.c.post(f"{ORGS}/{oid}/members", headers=csrf, json={"version": 1, "email": leaver})
    with api.ctx.db.session() as s:
        privacy.close_account(api.ctx, s, leaver, reason="sample")
    lid = _uid(api, leaver)
    assert api.c.post(f"{ORGS}/{oid}/owner", headers=csrf, json={"version": 2, "user_id": lid}).status_code == 409
    # a closed member can still be removed from the organization
    assert api.c.delete(f"{ORGS}/{oid}/members/{lid}", headers=csrf, params={"version": 2}).status_code == 200
