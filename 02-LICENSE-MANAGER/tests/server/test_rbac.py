"""Staff RBAC (BT-06.01.04): one permission matrix, every admin route uses it, roles managed by bt_admin only."""
from __future__ import annotations

import inspect
import re
import uuid
from pathlib import Path

import pytest
from sqlalchemy import select

from bt_license_server import rbac
from bt_license_server.api import routes_admin
from bt_license_server.models import AuditLog, StaffRole, User

DOC = Path(__file__).resolve().parents[2] / "docs" / "RBAC.md"
STAFF = "/v1/admin/staff"


def _uid(api, email: str) -> str:
    with api.ctx.db.session() as s:
        return str(s.execute(select(User.id).where(User.email == email)).scalar_one())


def test_doc_matrix_matches_code():
    text = DOC.read_text(encoding="utf-8").split("<!-- matrix-end -->")[0]
    rows = re.findall(r"^\| `([a-z_.]+)` \| [^|]+ \| (.+) \|$", text, re.M)
    in_doc = {perm: {r for r, mark in zip(rbac.ROLES, cells.split(" | "), strict=True) if mark.strip() == "✓"}
              for perm, cells in rows}
    assert in_doc == {p: set(r) for p, r in rbac.PERMISSIONS.items()}


def test_every_admin_route_asks_for_a_known_permission():
    public = {"login"}  # POST /admin/session: the sign-in itself
    for route in routes_admin.router.routes:
        fn = route.endpoint
        if fn.__name__ in public:
            continue
        src = inspect.getsource(fn)
        asked = re.findall(r'need\("([a-z_.]+)"\)', src)
        assert asked, f"{fn.__name__} does not check a permission"
        assert set(asked) <= set(rbac.PERMISSIONS), fn.__name__
        assert not re.search(r'"bt_(admin|sales|support)"', src), f"{fn.__name__} names a role directly"


def test_me_lists_permissions(api):
    api.admin_login("bt_support")
    me = api.c.get("/v1/admin/me").json()
    assert me["permissions"] == rbac.permissions_of({"bt_support"})
    assert "users.manage" in me["permissions"] and "licenses.issue" not in me["permissions"]


def test_only_bt_admin_sees_and_manages_staff(api):
    target, _ = api.staff("bt_support")
    tid = _uid(api, target)
    for role in ("bt_sales", "bt_support"):
        csrf = api.admin_login(role)
        assert api.c.get(STAFF).status_code == 403
        assert api.c.put(f"{STAFF}/{tid}/roles", headers=csrf,
                         json={"roles": ["bt_admin"], "expected": ["bt_support"]}).status_code == 403
    api.admin_login("bt_admin")
    body = api.c.get(STAFF).json()
    assert target in {i["email"] for i in body["items"]} and set(body["roles"]) == set(rbac.ROLES)
    assert body["permissions"]["staff.manage"] == ["bt_admin"]


def test_change_roles_takes_effect_and_is_audited(api):
    email, secret = api.staff("bt_support")
    from bt_license_server.security import totp_now

    from ..conftest import PASSWORD

    # the target signs in on another browser
    other = api.c.__class__(api.c.app)
    r = other.post("/v1/admin/session", json={"email": email, "password": PASSWORD,
                                              "totp": totp_now(secret, api.ctx.now().timestamp())})
    assert r.status_code == 200 and other.get("/v1/admin/audit").status_code == 200
    csrf = api.admin_login("bt_admin")
    tid = _uid(api, email)
    r = api.c.put(f"{STAFF}/{tid}/roles", headers=csrf, json={"roles": ["bt_sales"], "expected": ["bt_support"]})
    assert r.status_code == 200 and r.json()["roles"] == ["bt_sales"]
    assert other.get("/v1/admin/me").status_code == 401  # their session ended; next sign-in gets the new rights
    with api.ctx.db.session() as s:
        rec = s.execute(select(AuditLog).where(AuditLog.action == "staff.roles", AuditLog.target_id == tid)).scalar_one()
        assert rec.detail["before"] == ["bt_support"] and rec.detail["after"] == ["bt_sales"]
    # stale view -> 409, nothing changes
    r = api.c.put(f"{STAFF}/{tid}/roles", headers=csrf, json={"roles": [], "expected": ["bt_support"]})
    assert r.status_code == 409
    # remove all roles: no access at all, still listed as staff, never as a customer
    assert api.c.put(f"{STAFF}/{tid}/roles", headers=csrf, json={"roles": [], "expected": ["bt_sales"]}).json()["roles"] == []
    assert email not in api.c.get("/v1/admin/users").text
    assert api.c.get(f"/v1/admin/users/{tid}").status_code == 404
    r = other.post("/v1/admin/session", json={"email": email, "password": PASSWORD,
                                              "totp": totp_now(secret, api.ctx.now().timestamp() + 30)})
    assert r.status_code in (401, 403)


def test_cannot_lock_out_the_console(api):
    api.staff("bt_sales")
    csrf = api.admin_login("bt_admin")
    with api.ctx.db.session() as s:
        me = s.execute(select(StaffRole.user_id).where(StaffRole.role == "bt_admin")).scalar_one()
    r = api.c.put(f"{STAFF}/{me}/roles", headers=csrf, json={"roles": ["bt_sales"], "expected": ["bt_admin"]})
    assert r.status_code == 409 and "own" in r.json()["detail"]
    # another admin can be changed (the actor stays bt_admin, so the console keeps an admin)
    other_email, _ = api.staff("bt_admin")
    other = _uid(api, other_email)
    assert api.c.put(f"{STAFF}/{other}/roles", headers=csrf,
                     json={"roles": ["bt_support"], "expected": ["bt_admin"]}).status_code == 200


def test_customer_accounts_cannot_get_staff_roles(api):
    email = api.register()
    csrf = api.admin_login("bt_admin")
    r = api.c.put(f"{STAFF}/{_uid(api, email)}/roles", headers=csrf, json={"roles": ["bt_admin"], "expected": []})
    assert r.status_code == 404
    assert api.c.put(f"{STAFF}/{uuid.uuid4()}/roles", headers=csrf, json={"roles": [], "expected": []}).status_code == 404


@pytest.mark.parametrize("body", [{"roles": ["root"], "expected": []}, {"roles": ["bt_admin"]}, {"expected": []},
                                  {"roles": "bt_admin", "expected": []},
                                  {"roles": ["bt_admin"] * 4, "expected": []}, {"roles": [], "expected": [], "x": 1}])
def test_bad_role_bodies(api, body):
    email, _ = api.staff("bt_support")
    csrf = api.admin_login("bt_admin")
    assert api.c.put(f"{STAFF}/{_uid(api, email)}/roles", headers=csrf, json=body).status_code == 400


def test_role_change_needs_csrf_and_session(api):
    email, _ = api.staff("bt_support")
    tid = _uid(api, email)
    csrf = api.admin_login("bt_admin")
    assert api.c.put(f"{STAFF}/{tid}/roles", json={"roles": [], "expected": ["bt_support"]}).status_code == 403
    api.c.cookies.clear()
    assert api.c.put(f"{STAFF}/{tid}/roles", headers=csrf, json={"roles": [], "expected": ["bt_support"]}).status_code == 401
