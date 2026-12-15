"""BT-03.01.50–51: what the website (BT-02) relies on. All data is synthetic test data (example.com).

Covers: email links to the website pages, expired / used tokens, the HttpOnly cookie session + CSRF,
downloads with no release, SMTP failure, and repeated submissions. Network loss and database failure
are in test_admin_security.py (scenario 19) and tests/sdk (scenarios 10–12).
"""
from __future__ import annotations

import re

import pytest
from sqlalchemy import func, select

from bt_license_server.api.deps import WEB_COOKIE
from bt_license_server.models import AuthSession, EmailOutbox, OneTimeToken, User

from ..conftest import PASSWORD, Device

SITE = "https://www.example.invalid"


def set_setting(ctx, **values) -> None:
    for key, value in values.items():
        object.__setattr__(ctx.settings, key, value)


def last_mail(ctx, email: str) -> str:
    with ctx.db.session() as s:
        return s.execute(select(EmailOutbox.body).where(EmailOutbox.to_addr == email)
                         .order_by(EmailOutbox.id.desc())).scalars().first()


def web_login(api, email: str) -> str:
    r = api.c.post("/v1/auth/session", json={"email": email, "password": PASSWORD})
    assert r.status_code == 200, r.text
    return r.json()["csrf_token"]


# ------------------------------------------------------------------ email links (BT-03.01.50)


def test_verify_link_points_to_website_page(api, ctx):
    set_setting(ctx, public_base_url=SITE)
    email = api.register(verify=False)
    links = re.findall(r"https?://\S+", last_mail(ctx, email))
    assert len(links) == 1 and re.fullmatch(rf"{SITE}/account/verify/\?token=[A-Za-z0-9_-]{{40,}}", links[0])


def test_reset_link_points_to_website_page(api, ctx):
    set_setting(ctx, public_base_url=SITE)
    email = api.register()
    assert api.c.post("/v1/accounts/password-reset", json={"email": email}).status_code == 202
    links = re.findall(r"https?://\S+", last_mail(ctx, email))
    assert len(links) == 1 and re.fullmatch(rf"{SITE}/account/reset/\?token=[A-Za-z0-9_-]{{40,}}", links[0])


# ------------------------------------------------------------------ expired / used / unknown tokens


def test_verify_token_used_twice_says_already_used(api):
    email = api.register(verify=False)
    token = api.outbox_token(email)
    assert api.c.post("/v1/accounts/verify-email", json={"token": token}).status_code == 204
    again = api.c.post("/v1/accounts/verify-email", json={"token": token})  # double click / repeated submit
    assert again.status_code == 400 and again.json()["code"] == "BT-LIC-0403"


def test_verify_token_expired(api):
    email = api.register(verify=False)
    token = api.outbox_token(email)
    api.travel(1.01)  # 24 h 15 min later
    r = api.c.post("/v1/accounts/verify-email", json={"token": token})
    assert r.status_code == 400 and r.json()["code"] == "BT-LIC-0402"
    # recovery: registering again sends a fresh link that works
    assert api.c.post("/v1/accounts", json={"email": email, "password": PASSWORD, "name": "Sample User",
                                            "organization": "Sample Org", "accept_terms_version": "2026-12"}).status_code == 202
    assert api.c.post("/v1/accounts/verify-email", json={"token": api.outbox_token(email)}).status_code == 204


def test_unknown_token_and_wrong_purpose(api):
    r = api.c.post("/v1/accounts/verify-email", json={"token": "x" * 43})
    assert r.status_code == 400 and r.json()["code"] == "BT-LIC-0401"
    email = api.register()
    api.c.post("/v1/accounts/password-reset", json={"email": email})
    reset_token = api.outbox_token(email)
    r = api.c.post("/v1/accounts/verify-email", json={"token": reset_token})  # a reset token is not a verify token
    assert r.status_code == 400 and r.json()["code"] == "BT-LIC-0401"


def test_reset_token_expired_and_used(api):
    email = api.register()
    api.c.post("/v1/accounts/password-reset", json={"email": email})
    token = api.outbox_token(email)
    ok = api.c.post("/v1/accounts/password-reset/confirm", json={"token": token, "new_password": "another-long-pass"})
    assert ok.status_code == 204
    used = api.c.post("/v1/accounts/password-reset/confirm", json={"token": token, "new_password": "third-long-pass"})
    assert used.status_code == 400 and used.json()["code"] == "BT-LIC-0403"
    api.c.post("/v1/accounts/password-reset", json={"email": email})
    token = api.outbox_token(email)
    api.travel(31 / 1440)
    late = api.c.post("/v1/accounts/password-reset/confirm", json={"token": token, "new_password": "third-long-pass"})
    assert late.status_code == 400 and late.json()["code"] == "BT-LIC-0402"


# ------------------------------------------------------------------ website cookie session


def test_web_sign_in_sets_httponly_cookie_and_hides_token(api, ctx):
    set_setting(ctx, cookie_secure=True, cookie_path="/api/license")
    email = api.register()
    r = api.c.post("/v1/auth/session", json={"email": email, "password": PASSWORD})
    assert r.status_code == 200
    cookie = r.headers["set-cookie"]
    assert cookie.startswith(f"{WEB_COOKIE}=")
    for attr in ("HttpOnly", "Secure", "SameSite=strict", "Path=/api/license", "Max-Age=604800"):
        assert attr.lower() in cookie.lower(), attr
    session_token = cookie.split(";")[0].split("=", 1)[1]
    assert session_token not in r.text  # page scripts never see the session token
    body = r.json()
    assert set(body) == {"csrf_token", "user_id", "email", "name", "email_verified", "phone", "line_id"}
    assert body["email"] == email and body["email_verified"] is True
    assert "access_token" not in body and "refresh_token" not in body


def test_web_session_flow_with_csrf(api, ctx):
    email = api.register()
    csrf = web_login(api, email)
    me = api.c.get("/v1/me")  # cookie only, safe method: no CSRF needed
    assert me.status_code == 200 and me.json()["email"] == email
    assert api.c.get("/v1/auth/session").json()["csrf_token"] == csrf  # same token after a page reload
    no_csrf = api.c.post("/v1/trials")
    assert no_csrf.status_code == 403 and no_csrf.json()["code"] == "BT-LIC-1405"
    bad_csrf = api.c.post("/v1/trials", headers={"X-CSRF-Token": "x" * len(csrf)})
    assert bad_csrf.status_code == 403
    assert api.c.post("/v1/trials", headers={"X-CSRF-Token": csrf}).status_code == 201
    assert api.c.get("/v1/me/licenses").status_code == 200

    assert api.c.delete("/v1/auth/session").status_code == 403  # other sites cannot sign the user out
    out = api.c.delete("/v1/auth/session", headers={"X-CSRF-Token": csrf})
    assert out.status_code == 204 and f"{WEB_COOKIE}=" in out.headers["set-cookie"]
    assert api.c.get("/v1/me").status_code == 401
    assert api.c.delete("/v1/auth/session").status_code == 204  # signing out twice is fine


def test_stolen_cookie_value_is_useless_after_sign_out(api):
    email = api.register()
    csrf = web_login(api, email)
    value = api.c.cookies.get(WEB_COOKIE)
    api.c.delete("/v1/auth/session", headers={"X-CSRF-Token": csrf})
    api.c.cookies.set(WEB_COOKIE, value)
    assert api.c.get("/v1/me").status_code == 401


def test_web_sign_in_errors(api, ctx):
    email = api.register(verify=False)
    r = api.c.post("/v1/auth/session", json={"email": email, "password": PASSWORD})
    assert r.status_code == 403 and r.json()["code"] == "BT-LIC-1403" and "set-cookie" not in r.headers
    verified = api.register()
    wrong = api.c.post("/v1/auth/session", json={"email": verified, "password": "wrong-password-1"})
    unknown = api.c.post("/v1/auth/session", json={"email": "nobody@example.com", "password": "wrong-password-1"})
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json()["code"] == unknown.json()["code"] == "BT-LIC-1402"
    assert api.c.get("/v1/auth/session").status_code == 401
    extra = api.c.post("/v1/auth/session", json={"email": verified, "password": PASSWORD, "remember": True})
    assert extra.status_code == 400


def test_web_session_idle_and_absolute_expiry(api, ctx):
    email = api.register()
    web_login(api, email)
    api.travel(23 / 24)
    assert api.c.get("/v1/me").status_code == 200  # use within 24 h keeps it alive
    api.travel(25 / 24)
    assert api.c.get("/v1/me").status_code == 401  # idle > 24 h
    web_login(api, email)
    for _ in range(8):  # 7.2 days, used every 0.9 days
        api.travel(0.9)
        last = api.c.get("/v1/me").status_code
    assert last == 401  # absolute limit 7 days even when used every day


def test_bearer_header_wins_over_cookie(api):
    email = api.register()
    csrf = web_login(api, email)
    r = api.c.get("/v1/me", headers={"Authorization": "Bearer " + "x" * 43})
    assert r.status_code == 401  # a bad bearer is not rescued by the cookie
    assert api.c.post("/v1/auth/logout").status_code == 403  # cookie without CSRF: refused
    r = api.c.post("/v1/auth/logout", headers={"X-CSRF-Token": csrf})
    assert r.status_code == 401  # desktop logout needs a bearer token; the website uses DELETE /v1/auth/session


def test_web_session_rows_are_kind_web_and_hashed(api, ctx):
    email = api.register()
    web_login(api, email)
    value = api.c.cookies.get(WEB_COOKIE)
    with ctx.db.session() as s:
        rows = s.execute(select(AuthSession.kind, AuthSession.token_hash)).all()
    assert [r.kind for r in rows] == ["web"]
    assert value.encode() not in rows[0].token_hash


# ------------------------------------------------------------------ downloads (BT-03.01.51)


def test_no_release_yet(api, ctx, tmp_path):
    set_setting(ctx, download_files_dir=tmp_path / "empty-releases")  # catalog lists 0.1.0, file not uploaded
    assert api.c.get("/v1/releases").json() == {"releases": []}
    _, auth = api.user()
    r = api.c.post("/v1/downloads", headers=auth, json={"product": "vision-forge", "version": "1.0.0"})
    assert r.status_code == 404 and r.json()["code"] == "BT-LIC-4404"
    assert "url" not in r.text


def test_download_needs_verified_email_before_anything_else(api, sample_release):
    email = api.register(verify=False)
    assert api.c.post("/v1/auth/token", json={"email": email, "password": PASSWORD}).status_code == 403
    assert api.c.post("/v1/downloads", json={"product": "vision-forge", "version": "0.1.0"}).status_code == 401


def test_download_with_cookie_session_and_api_base_url(api, ctx, sample_release):
    set_setting(ctx, api_base_url=f"{SITE}/api/license")
    assert api.c.get("/v1/releases").json()["releases"] == [sample_release]
    csrf = web_login(api, api.register())
    body = {"product": "vision-forge", "version": "0.1.0"}
    assert api.c.post("/v1/downloads", json=body).status_code == 403  # cookie session needs CSRF
    r = api.c.post("/v1/downloads", json=body, headers={"X-CSRF-Token": csrf})
    assert r.status_code == 201
    assert re.fullmatch(rf"{SITE}/api/license/v1/downloads/[A-Za-z0-9_-]{{40,}}", r.json()["url"])
    other = api.c.post("/v1/downloads", json={**body, "version": "0.2.0"}, headers={"X-CSRF-Token": csrf})
    assert other.status_code == 404 and other.json()["code"] == "BT-LIC-4404"  # only released versions


def test_release_list_ignores_malformed_entries(api, ctx, tmp_path):
    path = tmp_path / "releases.json"
    f = '[{"platform": "windows-x64", "name": "a.exe", "size": 1, "sha256": "' + "a" * 64 + '"}]'
    path.write_text('{"releases": [{"product": "vision-forge", "version": "../x", "files": ' + f + '}, '
                    '{"product": "other", "version": "1.0.0", "files": ' + f + '}, '
                    '{"product": "vision-runtime", "version": "1.2.4"}, '
                    '{"product": "vision-runtime", "version": "1.2.3", "files": ' + f + '}]}', encoding="utf-8")
    set_setting(ctx, releases_file=path)
    out = api.c.get("/v1/releases").json()["releases"]
    assert [(r["product"], r["version"]) for r in out] == [("vision-runtime", "1.2.3")]


# ------------------------------------------------------------------ SMTP down


@pytest.fixture
def smtp_down(ctx):
    set_setting(ctx, smtp_host="127.0.0.1", smtp_port=9)  # nothing listens here: connection refused
    yield
    set_setting(ctx, smtp_host="", smtp_port=587)


def test_register_when_smtp_is_down_saves_nothing_and_retry_works(api, ctx, smtp_down):
    body = {"email": "smtp.down@example.com", "password": PASSWORD, "name": "Sample User", "organization": "Sample Org",
            "accept_terms_version": "2026-12"}
    r = api.c.post("/v1/accounts", json=body)
    assert r.status_code == 503 and r.json()["code"] == "BT-LIC-5504"
    assert r.headers["retry-after"] == "60"
    assert "Traceback" not in r.text and "127.0.0.1" not in r.text and "Connection" not in r.text
    with ctx.db.session() as s:
        assert s.execute(select(func.count()).select_from(User)).scalar_one() == 0
        assert s.execute(select(func.count()).select_from(OneTimeToken)).scalar_one() == 0
    set_setting(ctx, smtp_host="")  # mail is back (dev outbox)
    assert api.c.post("/v1/accounts", json=body).status_code == 202
    assert api.c.post("/v1/accounts/verify-email", json={"token": api.outbox_token(body["email"])}).status_code == 204


def test_password_reset_when_smtp_is_down(api, ctx):
    email = api.register()
    set_setting(ctx, smtp_host="127.0.0.1", smtp_port=9)
    try:
        r = api.c.post("/v1/accounts/password-reset", json={"email": email})
    finally:
        set_setting(ctx, smtp_host="", smtp_port=587)
    assert r.status_code == 503 and r.json()["code"] == "BT-LIC-5504"
    with ctx.db.session() as s:
        n = s.execute(select(func.count()).select_from(OneTimeToken)
                      .where(OneTimeToken.purpose == "reset_password")).scalar_one()
    assert n == 0  # no token without its email


def test_smtp_failure_is_logged_without_secrets(api, ctx, smtp_down, caplog):
    set_setting(ctx, smtp_password="smtp-secret-value")
    api.c.post("/v1/accounts", json={"email": "log.check@example.com", "password": PASSWORD, "name": "Sample User",
                                     "organization": "Sample Org", "accept_terms_version": "2026-12"})
    failed = [r for r in caplog.records if getattr(r, "event", "") == "email.failed"]
    assert failed and failed[0].error in ("ConnectionRefusedError", "TimeoutError", "OSError")
    assert "smtp-secret-value" not in caplog.text and PASSWORD not in caplog.text


# ------------------------------------------------------------------ repeated submissions


def test_repeated_register_and_reset_requests(api, ctx):
    email = api.register()
    for _ in range(3):  # user clicks "send" several times
        assert api.c.post("/v1/accounts/password-reset", json={"email": email}).status_code == 202
    token = api.outbox_token(email)  # only the newest link is needed; each one works once
    assert api.c.post("/v1/accounts/password-reset/confirm",
                      json={"token": token, "new_password": "another-long-pass"}).status_code == 204
    assert api.c.post("/v1/auth/token", json={"email": email, "password": "another-long-pass"}).status_code == 200


def test_expired_licence_is_reported_to_the_signed_in_page(api, ctx):
    """'สิทธิ์หมดอายุ': after the 90-day Lite trial ends, the signed-in page sees status 'expired'."""
    email, auth = api.user()
    lic = api.trial(auth)
    assert api.activate(auth, lic["license_id"], Device()).status_code == 201  # trial starts at first activation
    api.travel(91)
    web_login(api, email)
    mine = api.c.get("/v1/me/licenses").json()
    assert [x["status"] for x in mine] == ["expired"]
    # the account itself is untouched by licence expiry
    assert api.c.get("/v1/me").json()["email_verified"] is True


# ------------------------------------------------------------------ staging sample data


def _cli_env(monkeypatch, ctx, env: str) -> None:
    if not ctx.db.is_postgres:
        pytest.skip("staging / production settings refuse SQLite: run with BT_LICENSE_TEST_BACKEND=postgres")
    monkeypatch.setenv("BT_LICENSE_ENV", env)
    monkeypatch.setenv("BT_LICENSE_DATABASE_URL", ctx.settings.database_url)
    monkeypatch.setenv("BT_LICENSE_NEW_STAFF_PASSWORD", PASSWORD)
    monkeypatch.setenv("BT_LICENSE_SMTP_HOST", "smtp.example.invalid")
    monkeypatch.setenv("BT_LICENSE_PUBLIC_BASE_URL", SITE)
    monkeypatch.setenv("BT_LICENSE_COOKIE_SECURE", "true")


@pytest.mark.postgres
def test_seed_demo_on_staging_gives_labelled_accounts_including_an_expired_licence(api, ctx, monkeypatch):
    from bt_license_server import cli

    _cli_env(monkeypatch, ctx, "staging")
    assert cli.main(["seed-demo"]) == 0
    assert cli.main(["seed-demo"]) == 0  # running it twice adds nothing
    with ctx.db.session() as s:
        users = s.execute(select(User.email, User.name, User.accepted_terms_version)).all()
    assert len(users) == 4 and all(u.name.startswith("Sample") and u.accepted_terms_version == "sample" for u in users)
    csrf = web_login(api, "sample4@example.com")
    assert csrf
    assert [x["status"] for x in api.c.get("/v1/me/licenses").json()] == ["expired"]
    assert [x["order_reference"] for x in api.c.get("/v1/me/licenses").json()] == ["SAMPLE-0004"]


@pytest.mark.postgres
def test_seed_demo_refused_in_production(ctx, monkeypatch):
    from bt_license_server import cli

    _cli_env(monkeypatch, ctx, "production")
    with pytest.raises(SystemExit):
        cli.main(["seed-demo"])
    with ctx.db.session() as s:
        assert s.execute(select(func.count()).select_from(User)).scalar_one() == 0
