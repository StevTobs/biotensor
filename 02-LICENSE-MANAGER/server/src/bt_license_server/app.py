"""FastAPI application factory."""
from __future__ import annotations

import logging
import os
import re
import time
import uuid
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import DBAPIError, OperationalError
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import __version__, errors
from .config import Settings, load_settings
from .context import AppContext
from .db import Database
from .errors import ErrorCode, ProblemError
from .logging_setup import configure_logging, redact_text
from .metrics import RequestMetrics
from .request_context import current_request_id

log = logging.getLogger("bt_license.http")
MAX_BODY = 64 * 1024
_REQUEST_ID = re.compile(r"^[A-Za-z0-9._-]{8,64}$")

CSP = ("default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; "
       "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'")


def problem(error: ErrorCode, request: Request, detail: str | None = None,
            headers: dict[str, str] | None = None) -> JSONResponse:
    body = {"type": f"https://docs.biotensor.invalid/errors/{error.code}", "title": error.title,
            "status": error.status, "code": error.code, "request_id": getattr(request.state, "request_id", None)}
    if detail:
        body["detail"] = detail
    return JSONResponse(body, status_code=error.status, headers=headers, media_type="application/problem+json")


def create_app(settings: Settings | None = None, ctx: AppContext | None = None) -> FastAPI:
    if ctx is None:
        configure_logging(os.environ.get("BT_LICENSE_LOG_LEVEL", "INFO"))
        settings = settings or load_settings()
        ctx = AppContext(settings=settings, db=Database(settings.database_url))
    settings = ctx.settings
    app = FastAPI(title="BIOTENSOR License Server", version=__version__,
                  docs_url=None if settings.is_production else "/docs", redoc_url=None,
                  openapi_url=None if settings.is_production else "/openapi.json")
    app.state.ctx = ctx
    metrics = app.state.metrics = RequestMetrics()

    @app.middleware("http")
    async def request_context(request: Request, call_next):
        rid = request.headers.get("x-request-id", "")
        request.state.request_id = rid if _REQUEST_ID.match(rid) else uuid.uuid4().hex
        token = current_request_id.set(request.state.request_id)
        length = request.headers.get("content-length")
        if length and (not length.isdigit() or int(length) > MAX_BODY):
            response = problem(errors.VALIDATION, request, "Request body is too large")
        elif not length and "chunked" in request.headers.get("transfer-encoding", "").lower():
            # A chunked body has no length to check up front; every client of this API sends Content-Length.
            response = problem(errors.VALIDATION, request, "Content-Length is required")
        else:
            started = time.perf_counter()
            try:
                response = await call_next(request)
            except Exception:
                log.exception("unhandled error", extra={"request_id": request.state.request_id})
                response = problem(errors.INTERNAL, request)
            ms = round((time.perf_counter() - started) * 1000, 1)
            if not request.url.path.startswith(("/healthz", "/readyz")):  # monitor probes would hide real traffic
                metrics.record(response.status_code, ms)
            log.info("request", extra={
                "request_id": request.state.request_id, "method": request.method,
                "path": redact_text(request.url.path), "status": response.status_code, "ms": ms})
        current_request_id.reset(token)
        response.headers["X-Request-ID"] = request.state.request_id
        response.headers.setdefault("Content-Security-Policy", CSP)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
        if request.url.path.startswith("/v1/"):
            response.headers.setdefault("Cache-Control", "no-store")
        if settings.cookie_secure:
            response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
        return response

    @app.exception_handler(ProblemError)
    async def _problem(request: Request, exc: ProblemError):
        return problem(exc.error, request, exc.detail, exc.headers)

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError):
        err = exc.errors()[0] if exc.errors() else {}
        where = ".".join(str(p) for p in err.get("loc", ()) if p != "body")
        return problem(errors.VALIDATION, request, f"{where}: {err.get('msg', 'invalid')}".strip(": "))

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, exc: StarletteHTTPException):
        mapping = {404: errors.NOT_FOUND, 405: errors.NOT_FOUND}
        return problem(mapping.get(exc.status_code, errors.VALIDATION), request)

    @app.exception_handler(OperationalError)
    @app.exception_handler(DBAPIError)
    async def _db_down(request: Request, exc: Exception):
        log.error("database error", extra={"request_id": request.state.request_id, "error": type(exc).__name__})
        return problem(errors.UNAVAILABLE, request, "Database is unavailable, try again later",
                       headers={"Retry-After": "5"})

    from .api import routes_admin, routes_public

    app.include_router(routes_public.router)
    app.include_router(routes_admin.router)

    _mount_static(app, settings.admin_static_dir, settings.design_system_dir)
    return app


def _mount_static(app: FastAPI, admin_dir: Path | None, ds_dir: Path | None) -> None:
    if ds_dir and ds_dir.is_dir():
        for sub in ("tokens", "components"):  # CSS only; never the whole repo folder
            if (ds_dir / sub).is_dir():
                app.mount(f"/design-system/{sub}", StaticFiles(directory=ds_dir / sub), name=f"ds-{sub}")
    if admin_dir and admin_dir.is_dir():
        app.mount("/admin", StaticFiles(directory=admin_dir, html=True), name="admin")

        @app.get("/", include_in_schema=False)
        def root() -> RedirectResponse:
            return RedirectResponse("/admin/", status_code=307)
