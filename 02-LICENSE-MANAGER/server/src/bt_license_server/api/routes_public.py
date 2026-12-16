"""Customer, desktop-app and website endpoints under /v1 (OpenAPI: 07-SHARED/api-contracts/license-api.openapi.yaml)."""
from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Header, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from sqlalchemy import select, text

from .. import errors, policy
from ..context import iso
from ..errors import ProblemError
from ..guards import audit, idempotency_lookup, idempotency_store, rate_limit
from ..models import Activation, Device, License, SigningKey
from ..services import accounts, downloads, licensing, telemetry, tickets
from ..services import releases as release_service
from . import schemas
from .deps import CSRF_HEADER, WEB_COOKIE, bearer_token, client_ip, ctx_of, current_user, parse_uuid, web_session_token

router = APIRouter()


# ------------------------------------------------------------------ health


@router.get("/healthz", include_in_schema=False)
def healthz() -> dict[str, str]:
    return {"status": "ok"}


@router.get("/readyz", include_in_schema=False)
def readyz(request: Request) -> JSONResponse:
    """Ready = database answers and an active signing key is loadable (scenario 19: DB failure → 503)."""
    ctx = ctx_of(request)
    try:
        with ctx.db.session() as s:
            s.execute(text("SELECT 1"))
            licensing.active_signing_key(ctx, s)
    except ProblemError as exc:
        return JSONResponse({"status": "not_ready", "reason": exc.error.code}, status_code=503)
    except Exception:  # noqa: BLE001 - any database error means not ready
        return JSONResponse({"status": "not_ready", "reason": errors.UNAVAILABLE.code}, status_code=503)
    return JSONResponse({"status": "ready"})


# ------------------------------------------------------------------ accounts


@router.post("/v1/accounts", status_code=202)
def register(body: schemas.RegisterRequest, request: Request) -> Response:
    ctx, ip = ctx_of(request), client_ip(request)
    if body.phone is None and ctx.settings.register_require_phone:
        raise ProblemError(errors.VALIDATION, "phone: Field required")
    rate_limit(ctx, "register_ip", ip or "-")
    # Counted before the account lookup, so the limit is the same for new and existing addresses (no enumeration).
    rate_limit(ctx, "register_email", accounts.normalize_email(body.email))
    with ctx.db.session() as s:
        accounts.register(ctx, s, email=body.email, password=body.password, name=body.name, organization=body.organization,
                          accept_terms_version=body.accept_terms_version, marketing_opt_in=body.marketing_opt_in, ip=ip,
                          phone=body.phone, line_id=body.line_id)
    return Response(status_code=202)


@router.post("/v1/accounts/verify-email", status_code=204)
def verify_email(body: schemas.TokenOnly, request: Request) -> Response:
    ctx = ctx_of(request)
    rate_limit(ctx, "verify_ip", client_ip(request) or "-")
    with ctx.db.session() as s:
        accounts.verify_email(ctx, s, body.token)
    return Response(status_code=204)


@router.post("/v1/accounts/password-reset", status_code=202)
def password_reset(body: schemas.EmailOnly, request: Request) -> Response:
    ctx = ctx_of(request)
    rate_limit(ctx, "verify_ip", client_ip(request) or "-")
    with ctx.db.session() as s:
        accounts.request_password_reset(ctx, s, body.email)
    return Response(status_code=202)


@router.post("/v1/accounts/password-reset/confirm", status_code=204)
def password_reset_confirm(body: schemas.PasswordResetConfirm, request: Request) -> Response:
    ctx = ctx_of(request)
    rate_limit(ctx, "verify_ip", client_ip(request) or "-")
    with ctx.db.session() as s:
        accounts.reset_password(ctx, s, body.token, body.new_password)
    return Response(status_code=204)


# ------------------------------------------------------------------ desktop sign-in


def _tokens(pair: accounts.TokenPair) -> dict[str, Any]:
    return {"access_token": pair.access_token, "refresh_token": pair.refresh_token, "token_type": "Bearer",
            "expires_in": pair.expires_in}


@router.post("/v1/auth/token")
def token(body: schemas.LoginRequest, request: Request) -> dict[str, Any]:
    ctx, ip = ctx_of(request), client_ip(request)
    rate_limit(ctx, "login_ip", ip or "-")
    rate_limit(ctx, "login_account", body.email.lower())
    with ctx.db.session() as s:
        return _tokens(accounts.login(ctx, s, body.email, body.password, ip))


def _session_body(user, csrf: str) -> dict[str, Any]:
    return {"csrf_token": csrf, "user_id": str(user.id), "email": user.email, "name": user.name,
            "email_verified": user.email_verified_at is not None, "phone": user.phone, "line_id": user.line_id}


@router.post("/v1/auth/session")
def web_login(body: schemas.LoginRequest, request: Request) -> JSONResponse:
    """Website sign-in: sets the HttpOnly session cookie. The page keeps only csrf_token (useless without the cookie)."""
    ctx, ip = ctx_of(request), client_ip(request)
    rate_limit(ctx, "login_ip", ip or "-")
    rate_limit(ctx, "login_account", body.email.lower())
    with ctx.db.session() as s:
        token_value, user = accounts.web_login(ctx, s, body.email, body.password, ip)
        out = _session_body(user, accounts.web_csrf(token_value))
    resp = JSONResponse(out)
    resp.set_cookie(WEB_COOKIE, token_value, httponly=True, secure=ctx.settings.cookie_secure, samesite="strict",
                    path=ctx.settings.cookie_path, max_age=int(policy.WEB_SESSION_TTL.total_seconds()))
    return resp


@router.get("/v1/auth/session")
def web_session(request: Request) -> dict[str, Any]:
    """Who is signed in, and the CSRF token again (after a page reload)."""
    ctx = ctx_of(request)
    token_value = web_session_token(request)
    if token_value is None:
        raise ProblemError(errors.AUTH_REQUIRED)
    with ctx.db.session() as s:
        user, _ = accounts.session_user(ctx, s, token_value, ("web",))
        return _session_body(user, accounts.web_csrf(token_value))


@router.delete("/v1/auth/session", status_code=204)
def web_logout(request: Request) -> Response:
    """Always clears the cookie. A live session also needs X-CSRF-Token, so other sites cannot sign the user out."""
    ctx = ctx_of(request)
    token_value = web_session_token(request)
    if token_value is not None:
        accounts.check_web_csrf(token_value, request.headers.get(CSRF_HEADER, ""))
        with ctx.db.session() as s:
            accounts.logout(ctx, s, token_value)
    resp = Response(status_code=204)
    resp.delete_cookie(WEB_COOKIE, path=ctx.settings.cookie_path, secure=ctx.settings.cookie_secure, httponly=True,
                       samesite="strict")
    return resp


@router.post("/v1/auth/refresh")
def refresh_token(body: schemas.RefreshTokenRequest, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    rate_limit(ctx, "login_ip", client_ip(request) or "-")
    with ctx.db.session() as s:
        return _tokens(accounts.refresh_tokens(ctx, s, body.refresh_token))


@router.post("/v1/auth/logout", status_code=204)
def logout(request: Request) -> Response:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        user = current_user(ctx, s, request)
        token_value = bearer_token(request)  # the website signs out with DELETE /v1/auth/session
        accounts.logout(ctx, s, token_value)
        audit(s, "account.logout", "user", user.id, actor=user.id, ip=client_ip(request))
    return Response(status_code=204)


# ------------------------------------------------------------------ me


@router.get("/v1/me")
def me(request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        user = current_user(ctx, s, request)
        return _me_body(s, user)


def _me_body(s, user) -> dict[str, Any]:
    return {"user_id": str(user.id), "email": user.email, "name": user.name,
            "email_verified": user.email_verified_at is not None, "phone": user.phone, "line_id": user.line_id,
            "marketing_opt_in": user.marketing_opt_in, "organization": accounts.primary_org_name(s, user.id),
            "organizations": [str(o) for o in accounts.user_org_ids(s, user.id)]}


@router.patch("/v1/me")
def update_me(body: schemas.UpdateMeRequest, request: Request) -> dict[str, Any]:
    """The person edits their own contact details (Privacy 7: correction). Cookie callers need X-CSRF-Token."""
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        user = current_user(ctx, s, request)
        changed = accounts.update_profile(s, user, body.model_dump(exclude_unset=True), ip=client_ip(request))
        out = _me_body(s, user)
    return out | {"changed": changed}


@router.get("/v1/me/licenses")
def my_licenses(request: Request) -> list[dict[str, Any]]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        user = current_user(ctx, s, request)
        orgs = accounts.user_org_ids(s, user.id)
        lics = s.execute(select(License).where(License.organization_id.in_(orgs)).order_by(License.created_at)).scalars()
        now = ctx.now()
        return [{**licensing.license_view(s, lic, now),
                 "entitlements": ctx.catalog.entitlements_for(lic.edition, lic.custom_entitlements)} for lic in lics]


@router.get("/v1/me/activations")
def my_activations(request: Request) -> list[dict[str, Any]]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        user = current_user(ctx, s, request)
        orgs = accounts.user_org_ids(s, user.id)
        rows = s.execute(select(Activation, Device).join(Device, Device.id == Activation.device_id)
                         .join(License, License.id == Activation.license_id)
                         .where(License.organization_id.in_(orgs), Activation.status == "active")).all()
        return [{"activation_id": str(a.id), "license_id": str(a.license_id), "seat_no": a.seat_no,
                 "device_label": d.label, "app_product": a.app_product, "app_version": a.app_version,
                 "activated_at": iso(a.activated_at), "last_refresh_at": iso(a.last_refresh_at),
                 "mine": a.user_id == user.id} for a, d in rows]


# ------------------------------------------------------------------ licences and activation


@router.post("/v1/trials", status_code=201)
def start_trial(request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        user = current_user(ctx, s, request)
        lic = licensing.start_trial(ctx, s, user, client_ip(request))
        return licensing.license_view(s, lic, ctx.now())


@router.post("/v1/activations")
def activate(body: schemas.ActivationRequest, request: Request,
             idempotency_key: str = Header(alias="Idempotency-Key")) -> JSONResponse:
    ctx, ip = ctx_of(request), client_ip(request)
    try:
        key = uuid.UUID(idempotency_key)
    except ValueError as exc:
        raise ProblemError(errors.VALIDATION, "Idempotency-Key header must be a UUID") from exc
    rate_limit(ctx, "activate_license", str(body.license_id))
    payload = body.model_dump(mode="json")
    with ctx.db.session() as s:
        user = current_user(ctx, s, request)
        scope = f"activate:{user.id}"
        cached = idempotency_lookup(s, scope, key, payload)
        if cached:
            return JSONResponse(cached[1], status_code=cached[0])
        status, lease = licensing.activate(
            ctx, s, user=user, license_id=body.license_id,
            info=licensing.DeviceInfo(body.device.fingerprint, body.device.public_key, body.device.label,
                                      body.device.components),
            app_product=body.app.product, app_version=body.app.version, os_name=body.app.os, ip=ip)
        result = {"lease": lease}
        idempotency_store(s, scope, key, payload, status, result)
    return JSONResponse(result, status_code=status)


def _device_headers(request: Request) -> dict[str, str]:
    return {k: request.headers.get(k, "") for k in ("x-bt-device-signature", "x-bt-timestamp", "x-bt-nonce")}


@router.post("/v1/activations/{activation_id}/lease")
async def refresh_lease(activation_id: str, request: Request) -> JSONResponse:
    """Monthly validation. Authenticated by the device key, so it works without the user signing in again."""
    ctx, ip = ctx_of(request), client_ip(request)
    aid = parse_uuid(activation_id, "activation")
    raw = await request.body()
    try:
        body = schemas.RefreshRequest.model_validate_json(raw)
    except ValidationError as exc:
        raise ProblemError(errors.VALIDATION, _first_error(exc)) from exc

    def work() -> dict[str, Any]:
        rate_limit(ctx, "refresh_activation", str(aid))
        with ctx.db.session() as s:
            return licensing.refresh(ctx, s, activation_id=aid, method="POST", path=request.url.path,
                                     headers=_device_headers(request), body=raw,
                                     payload=body.model_dump(), ip=ip)

    return JSONResponse({"lease": await run_in_threadpool(work)})


@router.delete("/v1/activations/{activation_id}", status_code=204)
async def deactivate(activation_id: str, request: Request) -> Response:
    """Free this seat (device transfer). Signed by the device, or by a signed-in user of the organization."""
    ctx, ip = ctx_of(request), client_ip(request)
    aid = parse_uuid(activation_id, "activation")
    raw = await request.body()
    signed = bool(request.headers.get("x-bt-device-signature"))

    def work() -> None:
        with ctx.db.session() as s:
            if signed:
                licensing.deactivate_signed(ctx, s, activation_id=aid, method="DELETE", path=request.url.path,
                                            headers=_device_headers(request), body=raw, ip=ip)
            else:
                user = current_user(ctx, s, request)
                licensing.deactivate_by_user(ctx, s, user=user, activation_id=aid, ip=ip)

    await run_in_threadpool(work)
    return Response(status_code=204)


@router.get("/v1/keys")
def public_keys(request: Request) -> dict[str, Any]:
    """Lease verification keys. Clients pin the first key; later keys must carry an endorsement by a pinned key."""
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        rows = s.execute(select(SigningKey).where(SigningKey.purpose == "lease",
                                                  SigningKey.status.in_(("active", "retiring")))
                         .order_by(SigningKey.created_at)).scalars()
        return {"keys": [{"key_id": k.key_id, "public_key": k.public_key, "status": k.status,
                          "created_at": iso(k.created_at), "endorsed_by": k.endorsed_by,
                          "endorsement": k.endorsement} for k in rows]}


@router.get("/v1/catalog")
def catalog(request: Request) -> dict[str, Any]:
    """Public, read-only: editions and their default entitlements (no prices)."""
    cat = ctx_of(request).catalog
    out: dict[str, Any] = {"catalog_version": cat.version, "products": {}}
    for product, info in cat.products.items():
        out["products"][product] = {
            edition: {"terms": e["terms"], "entitlements": cat.entitlements_for(edition)}
            for edition, e in info["editions"].items()}
    out["products"].setdefault("vision-runtime", {})["runtime-free"] = {
        "terms": ["free"], "activation_required": False, "entitlements": cat.entitlements_for("runtime-free")}
    return out


# ------------------------------------------------------------------ downloads (BT-03.01.51)


@router.get("/v1/updates/{product}")
def update_check(product: str, request: Request, current: str = "", channel: str = "stable",
                 platform: str = "windows-x64") -> dict[str, Any]:
    """Signed update manifest for Vision Forge / Runtime (BT-06.01.08). No sign-in: an offline-licensed machine
    can still learn that a fix exists. Sends nothing about the machine beyond what is in the query."""
    ctx = ctx_of(request)
    if product not in release_service.PRODUCTS:
        raise ProblemError(errors.NOT_FOUND, "unknown product")
    if channel not in release_service.CHANNELS or platform not in release_service.PLATFORMS or len(current) > 40:
        raise ProblemError(errors.VALIDATION, "channel, platform or current is not valid")
    rate_limit(ctx, "update_check_ip", client_ip(request) or "-")
    with ctx.db.session() as s:
        key = licensing.active_signing_key(ctx, s)
        return release_service.update_manifest(ctx, s, key, product=product, current=current, channel=channel,
                                        platform=platform)


@router.get("/v1/releases")
def releases(request: Request) -> dict[str, Any]:
    """Published installers. Empty until a real release exists, so pages can say "not available yet"."""
    # Same shape as before BT-06.01.07 (no `channel` key); beta builds are offered only through /v1/updates?channel=beta.
    return {"releases": [{k: v for k, v in r.items() if k != "channel"}
                         for r in downloads.published(ctx_of(request)) if r["channel"] == "stable"]}


@router.post("/v1/downloads", status_code=201)
def create_download(body: schemas.DownloadRequest, request: Request) -> dict[str, Any]:
    ctx, ip = ctx_of(request), client_ip(request)
    with ctx.db.session() as s:
        user = current_user(ctx, s, request)
        user_id = user.id
    rate_limit(ctx, "download_user", str(user_id))
    with ctx.db.session() as s:
        user = current_user(ctx, s, request)
        return downloads.create_link(ctx, s, user, body.product, body.version, ip, body.platform)


# ------------------------------------------------------------------ support tickets (BT-06.01.09)


def _ticket_id(value: str) -> int:
    v = value.upper().removeprefix("T-")
    if not v.isdigit() or len(v) > 12:
        raise ProblemError(errors.NOT_FOUND, "ticket not found")
    return int(v)


def _ticket_write(request: Request, scope: str, payload: Any, action):
    """Rate limit per account, then optional Idempotency-Key replay (a retried submit creates nothing twice)."""
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        user_id = current_user(ctx, s, request).id
    rate_limit(ctx, "ticket_write_user", str(user_id))
    raw_key = request.headers.get("idempotency-key")
    key = None
    if raw_key is not None:
        try:
            key = uuid.UUID(raw_key)
        except ValueError as exc:
            raise ProblemError(errors.VALIDATION, "Idempotency-Key header must be a UUID") from exc
    with ctx.db.session() as s:
        user = current_user(ctx, s, request)
        if key is not None:
            cached = idempotency_lookup(s, f"{scope}:{user.id}", key, payload)
            if cached:
                return JSONResponse(cached[1], status_code=cached[0])
        result = action(ctx, s, user)
        if key is not None:
            idempotency_store(s, f"{scope}:{user.id}", key, payload, 201, result)
    return JSONResponse(result, status_code=201)


@router.post("/v1/support/tickets", status_code=201)
def create_ticket(body: schemas.CreateTicketRequest, request: Request) -> JSONResponse:
    """Open a support ticket (verified account). Text only: do not paste datasets, images or passwords."""
    return _ticket_write(request, "ticket-create", body.model_dump(mode="json"), lambda ctx, s, user: tickets.create(
        ctx, s, user=user, organization_id=body.organization_id, subject=body.subject, category=body.category,
        product=body.product, body=body.body, ip=client_ip(request)))


@router.get("/v1/support/tickets")
def list_my_tickets(request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    with ctx.db.session() as s:
        return tickets.my_tickets(s, current_user(ctx, s, request))


@router.get("/v1/support/tickets/{ticket_id}")
def my_ticket(ticket_id: str, request: Request) -> dict[str, Any]:
    ctx = ctx_of(request)
    tid = _ticket_id(ticket_id)
    with ctx.db.session() as s:
        return tickets.customer_detail(s, current_user(ctx, s, request), tid)


@router.post("/v1/support/tickets/{ticket_id}/messages", status_code=201)
def reply_my_ticket(ticket_id: str, body: schemas.TicketReplyRequest, request: Request) -> JSONResponse:
    tid = _ticket_id(ticket_id)
    return _ticket_write(request, f"ticket-reply-{tid}", body.model_dump(mode="json"),
                         lambda ctx, s, user: tickets.customer_reply(ctx, s, user=user, ticket_id=tid, body=body.body,
                                                                     ip=client_ip(request)))


# ------------------------------------------------------------------ telemetry (BT-06.01.14)


@router.post("/v1/telemetry", status_code=202)
def telemetry_batch(body: schemas.TelemetryBatch, request: Request) -> dict[str, Any]:
    """Opt-in usage counters. No sign-in and no account link; the IP is used for the rate limit only."""
    ctx = ctx_of(request)
    rate_limit(ctx, "telemetry_ip", client_ip(request) or "-")
    with ctx.db.session() as s:
        return telemetry.record(ctx, s, install_id=str(body.install_id), product=body.product,
                                app_version=body.app_version, os=body.os, events=body.model_dump()["events"])


@router.get("/v1/downloads/{token}", include_in_schema=False)
def redeem_download(token: str, request: Request) -> Response:
    """Spend the link, then let the gateway send the file (X-Accel-Redirect to an `internal` location).

    The body is empty: without the gateway (local runs) nothing is served. Resuming a broken download needs
    a new link because the token is spent on the first request.
    """
    ctx = ctx_of(request)
    if not (32 <= len(token) <= 128):
        raise ProblemError(errors.TOKEN_INVALID)
    with ctx.db.session() as s:
        f = downloads.redeem(ctx, s, token, client_ip(request))
    return Response(status_code=200, media_type="application/octet-stream", headers={
        "X-Accel-Redirect": f"{ctx.settings.download_internal_path}/{f.internal_path}",
        "Content-Disposition": f'attachment; filename="{f.name}"',
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
    })


def _first_error(exc: ValidationError) -> str:
    err = exc.errors()[0]
    where = ".".join(str(p) for p in err.get("loc", ()))
    return f"{where}: {err.get('msg')}" if where else str(err.get("msg"))

