"""Admin dashboard API under /v1/admin (BT-03.01.37–47). Staff only, MFA, cookie session + CSRF, RBAC."""
from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse

from .. import errors, policy
from ..errors import ProblemError
from ..guards import audit, idempotency_lookup, idempotency_store, rate_limit
from ..services import accounts, admin, licensing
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
def customers(request: Request, q: str | None = None, limit: int | None = None, offset: int | None = None) -> dict:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        current_staff(ctx, s, request, ALL_STAFF)
        return admin.customers(ctx, s, _q(q), limit, offset)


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


def _q(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    if len(value) > 100:
        raise ProblemError(errors.VALIDATION, "search text is too long")
    return value or None
