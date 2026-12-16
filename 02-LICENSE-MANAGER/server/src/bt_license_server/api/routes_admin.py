"""Admin dashboard API under /v1/admin (BT-03.01.37–47). Staff only, MFA, cookie session + CSRF, RBAC."""
from __future__ import annotations

import uuid
from datetime import date
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query, Request, Response
from fastapi.responses import JSONResponse

from .. import errors, policy, rbac
from ..errors import ProblemError
from ..guards import audit, idempotency_lookup, idempotency_store, rate_limit
from ..rbac import need
from ..services import (
    accounts,
    admin,
    customers,
    download_stats,
    licensing,
    organizations,
    releases,
    staff,
    system,
    telemetry,
    tickets,
    users,
)
from . import schemas
from .deps import ADMIN_COOKIE, client_ip, ctx_of, current_staff, parse_uuid
from .schemas import Product

router = APIRouter(prefix="/v1/admin")
DateFrom = Annotated[date | None, Query(alias="from")]  # ?from=YYYY-MM-DD (UTC)
DateTo = Annotated[date | None, Query(alias="to")]



@router.post("/session")
def login(body: schemas.AdminLogin, request: Request) -> JSONResponse:
    ctx, ip = ctx_of(request), client_ip(request)
    rate_limit(ctx, "admin_login_ip", ip or "-")
    rate_limit(ctx, "login_account", body.email.lower())
    with ctx.db.session() as s:
        token, csrf, user = accounts.admin_login(ctx, s, body.email, body.password, body.totp, ip)
        roles = sorted(accounts.staff_roles(s, user.id))
        out = {"csrf_token": csrf, "email": user.email, "name": user.name, "roles": roles}
    resp = JSONResponse(out)
    resp.set_cookie(ADMIN_COOKIE, token, httponly=True, secure=ctx.settings.cookie_secure, samesite="strict",
                    path="/v1/admin", max_age=int(policy.ADMIN_SESSION_TTL.total_seconds()))
    return resp


@router.delete("/session", status_code=204)
def logout(request: Request) -> Response:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("dashboard.read"))
        accounts.logout(ctx, s, request.cookies[ADMIN_COOKIE])
        audit(s, "admin.logout", "user", user.id, actor=user.id, ip=client_ip(request))
    resp = Response(status_code=204)
    resp.delete_cookie(ADMIN_COOKIE, path="/v1/admin")
    return resp


@router.get("/me")
def me(request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        user, roles = current_staff(ctx, s, request, need("dashboard.read"))
        return {"email": user.email, "name": user.name, "roles": sorted(roles),
                "permissions": rbac.permissions_of(roles)}


@router.get("/stats")
def stats(request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("dashboard.read"))
        return admin.stats(ctx, s)


@router.get("/customers")
def list_customers(request: Request, q: str | None = None, has_license: bool | None = None,
                   verified: bool | None = None, created_from: date | None = None, created_to: date | None = None,
                   sort: str | None = None, limit: int | None = None, offset: int | None = None) -> dict:
    """BT-03 search (q, limit, offset) plus BT-06.01.01 filters and sort; all staff roles may read."""
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("customers.read"))
        return customers.customers(ctx, s, q=_q(q), has_license=has_license, verified=verified,
                                   created_from=created_from, created_to=created_to, sort=_q(sort),
                                   limit=limit, offset=offset)


@router.get("/customers/{organization_id}")
def customer_detail(organization_id: str, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    oid = parse_uuid(organization_id, "customer")
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("customers.read"))
        return customers.customer_detail(ctx, s, oid)


@router.patch("/customers/{organization_id}")
def patch_customer(organization_id: str, body: schemas.PatchCustomerRequest, request: Request) -> JSONResponse:
    """Name and internal notes (bt_admin, bt_sales). Stale `version` = 409. Optional Idempotency-Key for retries."""
    ctx = ctx_of(request)
    oid = parse_uuid(organization_id, "customer")
    changes = body.changes()
    if not changes:
        raise ProblemError(errors.VALIDATION, "Nothing to change")
    raw_key = request.headers.get("idempotency-key")
    try:
        key = uuid.UUID(raw_key) if raw_key is not None else None
    except ValueError as exc:
        raise ProblemError(errors.VALIDATION, "Idempotency-Key header must be a UUID") from exc
    payload = {"organization_id": str(oid), **body.model_dump(mode="json", exclude_unset=True)}
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("customers.edit"))
        scope = f"admin-customer:{user.id}"
        if key is not None:
            cached = idempotency_lookup(s, scope, key, payload)
            if cached:
                return JSONResponse(cached[1], status_code=cached[0])
        result = customers.update_customer(ctx, s, actor=user, organization_id=oid, version=body.version,
                                           changes=changes, ip=client_ip(request))
        if key is not None:
            idempotency_store(s, scope, key, payload, 200, result)
    return JSONResponse(result)


# ------------------------------------------------------------------ organizations (BT-06.01.02)


@router.post("/organizations", status_code=201)
def create_organization(body: schemas.CreateOrganizationRequest, request: Request) -> JSONResponse:
    """Sales-led customer: create an organization for a person who already has an account (bt_admin, bt_sales)."""
    ctx = ctx_of(request)
    key = _required_idempotency_key(request)
    payload = body.model_dump(mode="json")
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("organizations.manage"))
        scope = f"admin-org-create:{user.id}"
        cached = idempotency_lookup(s, scope, key, payload)
        if cached:
            return JSONResponse(cached[1], status_code=cached[0])
        result = organizations.create_organization(ctx, s, actor=user, name=body.name, owner_email=body.owner_email,
                                                   notes=body.notes, ip=client_ip(request))
        idempotency_store(s, scope, key, payload, 201, result)
    return JSONResponse(result, status_code=201)


@router.post("/organizations/{organization_id}/members", status_code=201)
def add_member(organization_id: str, body: schemas.AddMemberRequest, request: Request) -> JSONResponse:
    ctx = ctx_of(request)
    oid = parse_uuid(organization_id, "customer")
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("organizations.manage"))
        result = organizations.add_member(ctx, s, actor=user, organization_id=oid, version=body.version,
                                          email=body.email, role=body.role, ip=client_ip(request))
    return JSONResponse(result, status_code=201)


@router.patch("/organizations/{organization_id}/members/{user_id}")
def change_member_role(organization_id: str, user_id: str, body: schemas.ChangeMemberRoleRequest,
                       request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    oid, uid = parse_uuid(organization_id, "customer"), parse_uuid(user_id, "member")
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("organizations.manage"))
        return organizations.change_role(ctx, s, actor=user, organization_id=oid, version=body.version,
                                         user_id=uid, role=body.role, ip=client_ip(request))


@router.delete("/organizations/{organization_id}/members/{user_id}")
def remove_member(organization_id: str, user_id: str, request: Request, version: int) -> dict[str, Any]:
    ctx = ctx_of(request)
    oid, uid = parse_uuid(organization_id, "customer"), parse_uuid(user_id, "member")
    if not 1 <= version <= 2_000_000_000:
        raise ProblemError(errors.VALIDATION, "version must be 1 or more")
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("organizations.manage"))
        return organizations.remove_member(ctx, s, actor=user, organization_id=oid, version=version,
                                           user_id=uid, ip=client_ip(request))


@router.post("/organizations/{organization_id}/owner")
def transfer_ownership(organization_id: str, body: schemas.TransferOwnershipRequest, request: Request) -> dict[str, Any]:
    """bt_admin only: the previous owner stays as org_admin."""
    ctx = ctx_of(request)
    oid = parse_uuid(organization_id, "customer")
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("organizations.transfer_owner"))
        return organizations.transfer_ownership(ctx, s, actor=user, organization_id=oid, version=body.version,
                                                user_id=body.user_id, ip=client_ip(request))


def _required_idempotency_key(request: Request) -> uuid.UUID:
    try:
        return uuid.UUID(request.headers.get("idempotency-key", ""))
    except ValueError as exc:
        raise ProblemError(errors.VALIDATION, "Idempotency-Key header must be a UUID") from exc


# ------------------------------------------------------------------ users (BT-06.01.03)


@router.get("/users")
def list_users(request: Request, q: str | None = None, status: str | None = None, verified: bool | None = None,
               sort: str | None = None, limit: int | None = None, offset: int | None = None) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("users.read"))
        return users.list_users(ctx, s, q=_q(q), status=_q(status), verified=verified, sort=_q(sort),
                                limit=limit, offset=offset)


@router.get("/users/{user_id}")
def user_detail(user_id: str, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    uid = parse_uuid(user_id, "user")
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("users.read"))
        return users.user_detail(ctx, s, uid)


@router.post("/users/{user_id}/lock")
def lock_user(user_id: str, body: schemas.LockUserRequest, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    uid = parse_uuid(user_id, "user")
    with ctx.db.session() as s:
        actor, _ = current_staff(ctx, s, request, need("users.manage"))
        return users.lock(ctx, s, actor=actor, user_id=uid, reason=body.reason.strip(), ip=client_ip(request))


@router.post("/users/{user_id}/unlock")
def unlock_user(user_id: str, body: schemas.UnlockUserRequest, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    uid = parse_uuid(user_id, "user")
    with ctx.db.session() as s:
        actor, _ = current_staff(ctx, s, request, need("users.manage"))
        return users.unlock(ctx, s, actor=actor, user_id=uid, reason=body.reason, ip=client_ip(request))


@router.post("/users/{user_id}/sessions/revoke")
def revoke_user_sessions(user_id: str, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    uid = parse_uuid(user_id, "user")
    with ctx.db.session() as s:
        actor, _ = current_staff(ctx, s, request, need("users.manage"))
        return users.revoke_sessions(ctx, s, actor=actor, user_id=uid, ip=client_ip(request))


@router.post("/users/{user_id}/verification-email", status_code=202)
def resend_verification(user_id: str, request: Request) -> Response:
    ctx = ctx_of(request)
    uid = parse_uuid(user_id, "user")
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("users.manage"))
    rate_limit(ctx, "admin_user_email", str(uid))
    with ctx.db.session() as s:
        actor, _ = current_staff(ctx, s, request, need("users.manage"))
        users.resend_verification(ctx, s, actor=actor, user_id=uid, ip=client_ip(request))
    return Response(status_code=202)


@router.post("/users/{user_id}/password-reset", status_code=202)
def send_password_reset(user_id: str, request: Request) -> Response:
    ctx = ctx_of(request)
    uid = parse_uuid(user_id, "user")
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("users.manage"))
    rate_limit(ctx, "admin_user_email", str(uid))
    with ctx.db.session() as s:
        actor, _ = current_staff(ctx, s, request, need("users.manage"))
        users.send_password_reset(ctx, s, actor=actor, user_id=uid, ip=client_ip(request))
    return Response(status_code=202)


# ------------------------------------------------------------------ staff roles (BT-06.01.04)


@router.get("/staff")
def list_staff(request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("staff.read"))
        return staff.list_staff(ctx, s)


@router.put("/staff/{user_id}/roles")
def set_staff_roles(user_id: str, body: schemas.SetStaffRolesRequest, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    uid = parse_uuid(user_id, "staff account")
    with ctx.db.session() as s:
        actor, _ = current_staff(ctx, s, request, need("staff.manage"))
        return staff.set_roles(ctx, s, actor=actor, user_id=uid, roles=list(body.roles), expected=list(body.expected),
                               ip=client_ip(request))


# ------------------------------------------------------------------ download statistics (BT-06.01.06)


@router.get("/downloads/stats")
def download_stats_view(request: Request, date_from: DateFrom = None,
                        date_to: DateTo = None, product: Product | None = None,
                        group: str | None = None) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("downloads.read"))
        return download_stats.stats(ctx, s, date_from=date_from, date_to=date_to, product=product, group=_q(group))


@router.get("/reports/downloads.csv")
def downloads_csv(request: Request, date_from: DateFrom = None,
                  date_to: DateTo = None, product: Product | None = None,
                  group: str | None = None) -> Response:
    """Aggregated counts only (no personal data); audited."""
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("downloads.export"))
        body = download_stats.stats_csv(ctx, s, date_from=date_from, date_to=date_to, product=product, group=_q(group))
        audit(s, "admin.report_export", "report", "downloads.csv", actor=user.id, ip=client_ip(request))
    return Response(body.encode("utf-8-sig"), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="downloads.csv"'})


@router.get("/products")
def products(request: Request) -> dict[str, Any]:
    """Products and editions come from the reviewed catalog file; read-only here by design."""
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("products.read"))
    cat = ctx.catalog
    return {"catalog_version": cat.version,
            "products": {p: {e: {"terms": v["terms"], "entitlements": cat.entitlements_for(e)}
                             for e, v in info["editions"].items()} for p, info in cat.products.items()},
            "features": {k: {"type": f.type, "requires": list(f.requires), "requires_any": list(f.requires_any)}
                         for k, f in cat.features.items()}}


@router.get("/licenses")
def list_licenses(request: Request, q: str | None = None, product: str | None = None, edition: str | None = None,
                  status: str | None = None, organization_id: str | None = None,
                  expiring_within_days: int | None = None,
                  limit: int | None = None, offset: int | None = None) -> dict[str, Any]:
    ctx = ctx_of(request)
    org = parse_uuid(organization_id, "organization") if organization_id else None
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("licenses.read"))
        return admin.licenses(ctx, s, q=_q(q), product=product, edition=edition, status=status,
                              organization_id=org, expiring_within_days=expiring_within_days,
                              limit=limit, offset=offset)


@router.post("/licenses", status_code=201)
def issue_license(body: schemas.IssueLicenseRequest, request: Request) -> JSONResponse:
    ctx, ip = ctx_of(request), client_ip(request)
    try:
        key = uuid.UUID(request.headers.get("idempotency-key", ""))
    except ValueError as exc:
        raise ProblemError(errors.VALIDATION, "Idempotency-Key header must be a UUID") from exc
    payload = body.model_dump(mode="json")
    with ctx.db.session() as s:
        user, roles = current_staff(ctx, s, request, need("licenses.issue"))
        if body.custom_entitlements:
            rbac.require(roles, "licenses.entitlements", "Only bt_admin can set custom entitlements")
        scope = f"admin-issue:{user.id}"
        cached = idempotency_lookup(s, scope, key, payload)
        if cached:
            return JSONResponse(cached[1], status_code=cached[0])
        lic = licensing.issue_license(ctx, s, actor=user, organization_id=body.organization_id, product=body.product,
                                      edition=body.edition, term=body.term, seats=body.seats, starts_at=body.starts_at,
                                      order_reference=body.order_reference, expires_at=body.expires_at,
                                      custom_entitlements=body.custom_entitlements, ip=ip)
        result = licensing.license_view(s, lic, ctx.now())
        idempotency_store(s, scope, key, payload, 201, result)
    return JSONResponse(result, status_code=201)


@router.get("/licenses/{license_id}")
def license_detail(license_id: str, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    lid = parse_uuid(license_id, "licence")
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("licenses.read"))
        return admin.license_detail(ctx, s, lid)


@router.patch("/licenses/{license_id}")
def patch_license(license_id: str, body: schemas.PatchLicenseRequest, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    lid = parse_uuid(license_id, "licence")
    changes = body.changes()
    if not changes:
        raise ProblemError(errors.VALIDATION, "Nothing to change")
    with ctx.db.session() as s:
        user, roles = current_staff(ctx, s, request, need("licenses.update"))
        lic = licensing.admin_update(ctx, s, actor=user, roles=roles, license_id=lid, changes=changes,
                                     ip=client_ip(request), expected_updated_at=body.expected_updated_at)
        return licensing.license_view(s, lic, ctx.now())


@router.get("/activations")
def list_activations(request: Request, q: str | None = None, status: str | None = None,
                     limit: int | None = None, offset: int | None = None) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("activations.read"))
        return admin.activations(ctx, s, q=_q(q), status=status, limit=limit, offset=offset)


@router.post("/activations/{activation_id}/reset", status_code=204)
def reset_activation(activation_id: str, request: Request) -> Response:
    ctx = ctx_of(request)
    aid = parse_uuid(activation_id, "activation")
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("activations.reset"))
        licensing.admin_reset(ctx, s, actor=user, activation_id=aid, ip=client_ip(request))
    return Response(status_code=204)


@router.get("/audit")
def audit_log(request: Request, action: str | None = None, target_id: str | None = None,
              target_type: str | None = None, actor: str | None = None, request_id: str | None = None,
              date_from: DateFrom = None, date_to: DateTo = None,
              limit: int | None = None, offset: int | None = None) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("audit.read"))
        return admin.audit_log(ctx, s, action=_q(action), target_id=_q(target_id), target_type=_q(target_type),
                               actor=_q(actor), request_id=_q(request_id), date_from=date_from, date_to=date_to,
                               limit=limit, offset=offset)


@router.get("/reports/audit.csv")
def audit_csv(request: Request, action: str | None = None, target_id: str | None = None,
              target_type: str | None = None, actor: str | None = None, request_id: str | None = None,
              date_from: DateFrom = None, date_to: DateTo = None) -> Response:
    """bt_admin only; the export is itself audited (admin.report_export) with its filters."""
    ctx = ctx_of(request)
    filters = {"action": _q(action), "target_id": _q(target_id), "target_type": _q(target_type), "actor": _q(actor),
               "request_id": _q(request_id), "date_from": date_from, "date_to": date_to}
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("audit.export"))
        body = admin.audit_csv(ctx, s, **filters)
        audit(s, "admin.report_export", "report", "audit.csv", actor=user.id, ip=client_ip(request),
              filters={k: str(v) for k, v in filters.items() if v is not None})
    return Response(body.encode("utf-8-sig"), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="audit.csv"'})


@router.get("/reports/licenses.csv")
def licenses_csv(request: Request) -> Response:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("licenses.export"))
        body = admin.licenses_csv(ctx, s)
        audit(s, "admin.report_export", "report", "licenses.csv", actor=user.id, ip=client_ip(request))
    return Response(body.encode("utf-8-sig"), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="licenses.csv"'})


@router.get("/reports/customers.csv")
def customers_csv(request: Request, q: str | None = None, has_license: bool | None = None,
                  verified: bool | None = None, created_from: date | None = None, created_to: date | None = None,
                  sort: str | None = None) -> Response:
    """Customer list with the same filters as GET /customers (bt_admin, bt_sales). No internal notes."""
    ctx = ctx_of(request)
    filters = {"q": _q(q), "has_license": has_license, "verified": verified, "created_from": created_from,
               "created_to": created_to, "sort": _q(sort)}
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("customers.export"))
        body = customers.customers_csv(ctx, s, **filters)
        audit(s, "admin.report_export", "report", "customers.csv", actor=user.id, ip=client_ip(request),
              filters={k: v for k, v in filters.items() if v is not None})
    return Response(body.encode("utf-8-sig"), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="customers.csv"'})


def _q(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    if len(value) > 100:
        raise ProblemError(errors.VALIDATION, "search text is too long")
    return value or None


# ------------------------------------------------------------------ application versions (BT-06.01.07)

ReleaseStatus = Literal["draft", "published", "withdrawn"]


@router.get("/releases")
def list_releases(request: Request, product: Product | None = None, status: ReleaseStatus | None = None) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("releases.read"))
        return releases.list_releases(s, product=product, status=status)


@router.post("/releases", status_code=201)
def create_release(body: schemas.CreateReleaseRequest, request: Request) -> JSONResponse:
    """Register an installer that the release pipeline built, signed and uploaded (draft; bt_admin)."""
    ctx = ctx_of(request)
    key = _required_idempotency_key(request)
    payload = body.model_dump(mode="json")
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("releases.manage"))
        scope = f"admin-release-create:{user.id}"
        cached = idempotency_lookup(s, scope, key, payload)
        if cached:
            return JSONResponse(cached[1], status_code=cached[0])
        result = releases.create(ctx, s, actor=user, product=body.product, version=body.version, channel=body.channel,
                                 files=payload["files"], release_notes=body.release_notes,
                                 min_supported_version=body.min_supported_version, ip=client_ip(request))
        idempotency_store(s, scope, key, payload, 201, result)
    return JSONResponse(result, status_code=201)


@router.patch("/releases/{release_id}")
def patch_release(release_id: str, body: schemas.PatchReleaseRequest, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    rid = parse_uuid(release_id, "release")
    changes = body.changes()
    if "files" in changes and changes["files"] is not None:
        changes["files"] = body.model_dump(mode="json")["files"]
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("releases.manage"))
        return releases.update(ctx, s, actor=user, release_id=rid, row_version=body.row_version, changes=changes,
                               ip=client_ip(request))


@router.post("/releases/{release_id}/publish")
def publish_release(release_id: str, body: schemas.ReleaseActionRequest, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    rid = parse_uuid(release_id, "release")
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("releases.manage"))
        return releases.publish(ctx, s, actor=user, release_id=rid, row_version=body.row_version, ip=client_ip(request))


@router.post("/releases/{release_id}/withdraw")
def withdraw_release(release_id: str, body: schemas.WithdrawReleaseRequest, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    rid = parse_uuid(release_id, "release")
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("releases.manage"))
        return releases.withdraw(ctx, s, actor=user, release_id=rid, row_version=body.row_version,
                                 reason=body.reason.strip(), ip=client_ip(request))


# ------------------------------------------------------------------ support tickets (BT-06.01.09)

TicketStatusFilter = Literal["active", "open", "pending_customer", "resolved", "closed"]


def _ticket_id(value: str) -> int:
    v = value.upper().removeprefix("T-")
    if not v.isdigit() or len(v) > 12:
        raise ProblemError(errors.NOT_FOUND, "ticket not found")
    return int(v)


@router.get("/tickets")
def list_tickets(request: Request, q: str | None = None, status: TicketStatusFilter | None = None,
                 priority: Literal["low", "normal", "high", "urgent"] | None = None,
                 category: Literal["license", "installation", "bug", "question", "other"] | None = None,
                 assignee: Literal["me", "none"] | None = None,
                 limit: int | None = None, offset: int | None = None) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("tickets.read"))
        return tickets.list_tickets(s, actor=user, q=_q(q), status=status, priority=priority, category=category,
                                    assignee=assignee, limit=limit, offset=offset)


@router.get("/tickets/{ticket_id}")
def ticket_detail(ticket_id: str, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    tid = _ticket_id(ticket_id)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("tickets.read"))
        return tickets.detail(s, tid)


@router.post("/tickets/{ticket_id}/messages", status_code=201)
def reply_ticket(ticket_id: str, body: schemas.StaffTicketReplyRequest, request: Request) -> JSONResponse:
    """Answer the customer (status -> pending_customer, mail with a link only) or add an internal note."""
    ctx = ctx_of(request)
    tid = _ticket_id(ticket_id)
    raw_key = request.headers.get("idempotency-key")
    key = _required_idempotency_key(request) if raw_key is not None else None
    payload = body.model_dump(mode="json")
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("tickets.manage"))
        scope = f"admin-ticket-reply-{tid}:{user.id}"
        if key is not None:
            cached = idempotency_lookup(s, scope, key, payload)
            if cached:
                return JSONResponse(cached[1], status_code=cached[0])
        result = tickets.staff_reply(ctx, s, actor=user, ticket_id=tid, body=body.body, internal=body.internal,
                                     ip=client_ip(request))
        if key is not None:
            idempotency_store(s, scope, key, payload, 201, result)
    return JSONResponse(result, status_code=201)


@router.patch("/tickets/{ticket_id}")
def patch_ticket(ticket_id: str, body: schemas.PatchTicketRequest, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    tid = _ticket_id(ticket_id)
    changes = body.changes()
    if any(changes.get(k, "") is None for k in ("status", "priority")):
        raise ProblemError(errors.VALIDATION, "status and priority cannot be null")
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, need("tickets.manage"))
        return tickets.update(ctx, s, actor=user, ticket_id=tid, row_version=body.row_version, changes=changes,
                              ip=client_ip(request))


# ------------------------------------------------------------------ system status (BT-06.01.11)


@router.get("/system")
def system_status(request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("system.read"))
        return system.status(ctx, s, request.app.state.metrics.snapshot())


# ------------------------------------------------------------------ telemetry (BT-06.01.14)


@router.get("/telemetry")
def telemetry_summary(request: Request, date_from: DateFrom = None, date_to: DateTo = None,
                      product: Product | None = None) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, need("telemetry.read"))
        return telemetry.summary(ctx, s, date_from=date_from, date_to=date_to, product=product)
