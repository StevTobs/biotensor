"""Admin dashboard API under /v1/admin (BT-03.01.37–47). Staff only, MFA, cookie session + CSRF, RBAC."""
from __future__ import annotations

import uuid
from datetime import date
from typing import Any

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse

from .. import errors, policy
from ..errors import ProblemError
from ..guards import audit, idempotency_lookup, idempotency_store, rate_limit
from ..services import accounts, admin, customers, licensing, organizations, users
from . import schemas
from .deps import ADMIN_COOKIE, client_ip, ctx_of, current_staff, parse_uuid

router = APIRouter(prefix="/v1/admin")

ALL_STAFF: set[str] = {"bt_admin", "bt_sales", "bt_support"}
SALES = {"bt_admin", "bt_sales"}
SUPPORT = {"bt_admin", "bt_support"}
ADMIN_ONLY = {"bt_admin"}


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
        user, _ = current_staff(ctx, s, request, ALL_STAFF)
        accounts.logout(ctx, s, request.cookies[ADMIN_COOKIE])
        audit(s, "admin.logout", "user", user.id, actor=user.id, ip=client_ip(request))
    resp = Response(status_code=204)
    resp.delete_cookie(ADMIN_COOKIE, path="/v1/admin")
    return resp


@router.get("/me")
def me(request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        user, roles = current_staff(ctx, s, request, ALL_STAFF)
        return {"email": user.email, "name": user.name, "roles": sorted(roles)}


@router.get("/stats")
def stats(request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, ALL_STAFF)
        return admin.stats(ctx, s)


@router.get("/customers")
def list_customers(request: Request, q: str | None = None, has_license: bool | None = None,
                   verified: bool | None = None, created_from: date | None = None, created_to: date | None = None,
                   sort: str | None = None, limit: int | None = None, offset: int | None = None) -> dict:
    """BT-03 search (q, limit, offset) plus BT-06.01.01 filters and sort; all staff roles may read."""
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, ALL_STAFF)
        return customers.customers(ctx, s, q=_q(q), has_license=has_license, verified=verified,
                                   created_from=created_from, created_to=created_to, sort=_q(sort),
                                   limit=limit, offset=offset)


@router.get("/customers/{organization_id}")
def customer_detail(organization_id: str, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    oid = parse_uuid(organization_id, "customer")
    with ctx.db.session() as s:
        current_staff(ctx, s, request, ALL_STAFF)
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
        user, _ = current_staff(ctx, s, request, SALES)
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
        user, _ = current_staff(ctx, s, request, SALES)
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
        user, _ = current_staff(ctx, s, request, SALES)
        result = organizations.add_member(ctx, s, actor=user, organization_id=oid, version=body.version,
                                          email=body.email, role=body.role, ip=client_ip(request))
    return JSONResponse(result, status_code=201)


@router.patch("/organizations/{organization_id}/members/{user_id}")
def change_member_role(organization_id: str, user_id: str, body: schemas.ChangeMemberRoleRequest,
                       request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    oid, uid = parse_uuid(organization_id, "customer"), parse_uuid(user_id, "member")
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, SALES)
        return organizations.change_role(ctx, s, actor=user, organization_id=oid, version=body.version,
                                         user_id=uid, role=body.role, ip=client_ip(request))


@router.delete("/organizations/{organization_id}/members/{user_id}")
def remove_member(organization_id: str, user_id: str, request: Request, version: int) -> dict[str, Any]:
    ctx = ctx_of(request)
    oid, uid = parse_uuid(organization_id, "customer"), parse_uuid(user_id, "member")
    if not 1 <= version <= 2_000_000_000:
        raise ProblemError(errors.VALIDATION, "version must be 1 or more")
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, SALES)
        return organizations.remove_member(ctx, s, actor=user, organization_id=oid, version=version,
                                           user_id=uid, ip=client_ip(request))


@router.post("/organizations/{organization_id}/owner")
def transfer_ownership(organization_id: str, body: schemas.TransferOwnershipRequest, request: Request) -> dict[str, Any]:
    """bt_admin only: the previous owner stays as org_admin."""
    ctx = ctx_of(request)
    oid = parse_uuid(organization_id, "customer")
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, ADMIN_ONLY)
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
        current_staff(ctx, s, request, ALL_STAFF)
        return users.list_users(ctx, s, q=_q(q), status=_q(status), verified=verified, sort=_q(sort),
                                limit=limit, offset=offset)


@router.get("/users/{user_id}")
def user_detail(user_id: str, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    uid = parse_uuid(user_id, "user")
    with ctx.db.session() as s:
        current_staff(ctx, s, request, ALL_STAFF)
        return users.user_detail(ctx, s, uid)


@router.post("/users/{user_id}/lock")
def lock_user(user_id: str, body: schemas.LockUserRequest, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    uid = parse_uuid(user_id, "user")
    with ctx.db.session() as s:
        actor, _ = current_staff(ctx, s, request, SUPPORT)
        return users.lock(ctx, s, actor=actor, user_id=uid, reason=body.reason.strip(), ip=client_ip(request))


@router.post("/users/{user_id}/unlock")
def unlock_user(user_id: str, body: schemas.UnlockUserRequest, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    uid = parse_uuid(user_id, "user")
    with ctx.db.session() as s:
        actor, _ = current_staff(ctx, s, request, SUPPORT)
        return users.unlock(ctx, s, actor=actor, user_id=uid, reason=body.reason, ip=client_ip(request))


@router.post("/users/{user_id}/sessions/revoke")
def revoke_user_sessions(user_id: str, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    uid = parse_uuid(user_id, "user")
    with ctx.db.session() as s:
        actor, _ = current_staff(ctx, s, request, SUPPORT)
        return users.revoke_sessions(ctx, s, actor=actor, user_id=uid, ip=client_ip(request))


@router.post("/users/{user_id}/verification-email", status_code=202)
def resend_verification(user_id: str, request: Request) -> Response:
    ctx = ctx_of(request)
    uid = parse_uuid(user_id, "user")
    with ctx.db.session() as s:
        current_staff(ctx, s, request, SUPPORT)
    rate_limit(ctx, "admin_user_email", str(uid))
    with ctx.db.session() as s:
        actor, _ = current_staff(ctx, s, request, SUPPORT)
        users.resend_verification(ctx, s, actor=actor, user_id=uid, ip=client_ip(request))
    return Response(status_code=202)


@router.post("/users/{user_id}/password-reset", status_code=202)
def send_password_reset(user_id: str, request: Request) -> Response:
    ctx = ctx_of(request)
    uid = parse_uuid(user_id, "user")
    with ctx.db.session() as s:
        current_staff(ctx, s, request, SUPPORT)
    rate_limit(ctx, "admin_user_email", str(uid))
    with ctx.db.session() as s:
        actor, _ = current_staff(ctx, s, request, SUPPORT)
        users.send_password_reset(ctx, s, actor=actor, user_id=uid, ip=client_ip(request))
    return Response(status_code=202)


@router.get("/products")
def products(request: Request) -> dict[str, Any]:
    """Products and editions come from the reviewed catalog file; read-only here by design."""
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, ALL_STAFF)
    cat = ctx.catalog
    return {"catalog_version": cat.version,
            "products": {p: {e: {"terms": v["terms"], "entitlements": cat.entitlements_for(e)}
                             for e, v in info["editions"].items()} for p, info in cat.products.items()},
            "features": {k: {"type": f.type, "requires": list(f.requires), "requires_any": list(f.requires_any)}
                         for k, f in cat.features.items()}}


@router.get("/licenses")
def list_licenses(request: Request, q: str | None = None, product: str | None = None, edition: str | None = None,
                  status: str | None = None, organization_id: str | None = None,
                  limit: int | None = None, offset: int | None = None) -> dict[str, Any]:
    ctx = ctx_of(request)
    org = parse_uuid(organization_id, "organization") if organization_id else None
    with ctx.db.session() as s:
        current_staff(ctx, s, request, ALL_STAFF)
        return admin.licenses(ctx, s, q=_q(q), product=product, edition=edition, status=status,
                              organization_id=org, limit=limit, offset=offset)


@router.post("/licenses", status_code=201)
def issue_license(body: schemas.IssueLicenseRequest, request: Request) -> JSONResponse:
    ctx, ip = ctx_of(request), client_ip(request)
    try:
        key = uuid.UUID(request.headers.get("idempotency-key", ""))
    except ValueError as exc:
        raise ProblemError(errors.VALIDATION, "Idempotency-Key header must be a UUID") from exc
    payload = body.model_dump(mode="json")
    with ctx.db.session() as s:
        user, roles = current_staff(ctx, s, request, SALES)
        if body.custom_entitlements and "bt_admin" not in roles:
            raise ProblemError(errors.FORBIDDEN, "Only bt_admin can set custom entitlements")
        scope = f"admin-issue:{user.id}"
        cached = idempotency_lookup(s, scope, key, payload)
        if cached:
            return JSONResponse(cached[1], status_code=cached[0])
        lic = licensing.issue_license(ctx, s, actor=user, organization_id=body.organization_id, product=body.product,
                                      edition=body.edition, term=body.term, seats=body.seats, starts_at=body.starts_at,
                                      order_reference=body.order_reference,
                                      custom_entitlements=body.custom_entitlements, ip=ip)
        result = licensing.license_view(s, lic, ctx.now())
        idempotency_store(s, scope, key, payload, 201, result)
    return JSONResponse(result, status_code=201)


@router.get("/licenses/{license_id}")
def license_detail(license_id: str, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    lid = parse_uuid(license_id, "licence")
    with ctx.db.session() as s:
        current_staff(ctx, s, request, ALL_STAFF)
        return admin.license_detail(ctx, s, lid)


@router.patch("/licenses/{license_id}")
def patch_license(license_id: str, body: schemas.PatchLicenseRequest, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    lid = parse_uuid(license_id, "licence")
    changes = body.changes()
    if not changes:
        raise ProblemError(errors.VALIDATION, "Nothing to change")
    with ctx.db.session() as s:
        user, roles = current_staff(ctx, s, request, SALES)
        lic = licensing.admin_update(ctx, s, actor=user, roles=roles, license_id=lid, changes=changes,
                                     ip=client_ip(request))
        return licensing.license_view(s, lic, ctx.now())


@router.get("/activations")
def list_activations(request: Request, q: str | None = None, status: str | None = None,
                     limit: int | None = None, offset: int | None = None) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, ALL_STAFF)
        return admin.activations(ctx, s, q=_q(q), status=status, limit=limit, offset=offset)


@router.post("/activations/{activation_id}/reset", status_code=204)
def reset_activation(activation_id: str, request: Request) -> Response:
    ctx = ctx_of(request)
    aid = parse_uuid(activation_id, "activation")
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, SUPPORT)
        licensing.admin_reset(ctx, s, actor=user, activation_id=aid, ip=client_ip(request))
    return Response(status_code=204)


@router.get("/audit")
def audit_log(request: Request, action: str | None = None, target_id: str | None = None,
              limit: int | None = None, offset: int | None = None) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, SUPPORT)
        return admin.audit_log(ctx, s, action=_q(action), target_id=_q(target_id), limit=limit, offset=offset)


@router.get("/reports/licenses.csv")
def licenses_csv(request: Request) -> Response:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        user, _ = current_staff(ctx, s, request, SALES)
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
        user, _ = current_staff(ctx, s, request, SALES)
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
