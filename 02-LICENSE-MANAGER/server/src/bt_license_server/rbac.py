"""Role-based access control for BIOTENSOR staff (BT-06.01.04). The one place that says which role may do what.

Routes ask for a permission (`need("customers.edit")`), never for role names, so changing who may do something
is a one-line change here, reviewed like code. `docs/RBAC.md` lists the same matrix and a test keeps both in sync.
Customer roles (org_owner / org_admin / org_member) are a separate thing: they decide what a person may do with
their own organization's licences on the website and in the apps.
"""
from __future__ import annotations

from . import errors
from .errors import ProblemError

ROLES: tuple[str, ...] = ("bt_admin", "bt_sales", "bt_support")
ROLE_DESCRIPTIONS = {
    "bt_admin": "ผู้ดูแลระบบ: ทุกอย่าง รวมถึงสถานะ License, entitlement, โอนเจ้าขององค์กร, บทบาทเจ้าหน้าที่",
    "bt_sales": "ฝ่ายขาย: ลูกค้า องค์กร ออก / ต่ออายุ License รายงาน",
    "bt_support": "ฝ่ายสนับสนุน: ผู้ใช้ (ล็อก / ปลดล็อก / อีเมล), Reset เครื่อง, Audit Log",
}

_ALL = frozenset(ROLES)
_SALES = frozenset({"bt_admin", "bt_sales"})
_SUPPORT = frozenset({"bt_admin", "bt_support"})
_ADMIN = frozenset({"bt_admin"})

PERMISSIONS: dict[str, frozenset[str]] = {
    "dashboard.read": _ALL,
    "products.read": _ALL,
    "customers.read": _ALL,
    "customers.edit": _SALES,
    "customers.export": _SALES,
    "organizations.manage": _SALES,
    "organizations.transfer_owner": _ADMIN,
    "users.read": _ALL,
    "users.manage": _SUPPORT,
    "licenses.read": _ALL,
    "licenses.issue": _SALES,
    "licenses.update": _SALES,            # renew, seats
    "licenses.change_status": _ADMIN,     # suspend / reinstate / revoke
    "licenses.entitlements": _ADMIN,      # custom entitlements on issue or update
    "licenses.trial_length": _ADMIN,
    "licenses.export": _SALES,
    "downloads.read": _ALL,
    "downloads.export": _SALES,
    "releases.read": _ALL,
    "releases.manage": _ADMIN,           # register, publish, withdraw application versions
    "tickets.read": _ALL,
    "tickets.manage": _SUPPORT,          # reply, internal note, status, priority, assignee
    "activations.read": _ALL,
    "activations.reset": _SUPPORT,
    "audit.read": _SUPPORT,
    "audit.export": _ADMIN,
    "system.read": _SUPPORT,             # BT-06.01.11 system status
    "telemetry.read": _ALL,              # BT-06.01.14 opt-in usage aggregates
    "staff.read": _ADMIN,
    "staff.manage": _ADMIN,
}


def need(permission: str) -> set[str]:
    """Roles allowed to use `permission` (for current_staff). Unknown names fail loudly at import / test time."""
    return set(PERMISSIONS[permission])


def allowed(roles: set[str], permission: str) -> bool:
    return bool(roles & PERMISSIONS[permission])


def require(roles: set[str], permission: str, message: str) -> None:
    if not allowed(roles, permission):
        raise ProblemError(errors.FORBIDDEN, message)


def permissions_of(roles: set[str]) -> list[str]:
    return sorted(p for p, allowed_roles in PERMISSIONS.items() if roles & allowed_roles)
