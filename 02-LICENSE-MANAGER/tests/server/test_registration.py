"""BT-03.01.01 User Registration — mandatory scenarios (docs/TEST_REPORT_BT-03.01.01.md).

Numbers in test names refer to the scenario list in that report. All data is synthetic (example.com).
Runs on SQLite by default and on PostgreSQL with BT_LICENSE_TEST_BACKEND=postgres.
"""
from __future__ import annotations

import json
import logging
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, inspect, select, text

from bt_license_server import migrate
from bt_license_server.app import MAX_BODY, create_app
from bt_license_server.context import AppContext
from bt_license_server.db import Database
from bt_license_server.logging_setup import JsonFormatter
from bt_license_server.models import (
    Activation,
    AuditLog,
    EmailOutbox,
    License,
    Membership,
    Organization,
    StaffRole,
    User,
)

from ..conftest import PASSWORD, postgres_url

URL = "/v1/accounts"


def body(email: str = "new.user@example.com", **extra) -> dict:
    data = {"email": email, "password": PASSWORD, "name": "Sample User", "organization": "Sample Org",
            "accept_terms_version": "2026-12"}
    data.update(extra)
    return data


def count(ctx: AppContext, model, *where) -> int:
    with ctx.db.session() as s:
        return s.execute(select(func.count()).select_from(model).where(*where)).scalar_one()


def user_row(ctx: AppContext, email: str) -> User:
    with ctx.db.session() as s:
        user = s.execute(select(User).where(User.email == email)).scalar_one()
        s.expunge(user)
        return user


def no_limits(ctx: AppContext) -> None:
    object.__setattr__(ctx.settings, "rate_limits_enabled", False)


# ------------------------------------------------------------------ functional


def test_01_valid_registration_creates_one_account(client, ctx):
    r = client.post(URL, json=body())
    assert r.status_code == 202 and r.content == b""
    user = user_row(ctx, "new.user@example.com")
    assert user.name == "Sample User" and user.accepted_terms_version == "2026-12"
    assert user.created_at.tzinfo is not None and user.created_at.utcoffset().total_seconds() == 0  # UTC
    assert count(ctx, EmailOutbox, EmailOutbox.to_addr == "new.user@example.com") == 1  # verification mail queued


@pytest.mark.parametrize("missing", ["email", "password", "name", "organization", "accept_terms_version"])
def test_02_missing_required_field(client, ctx, missing):
    data = body()
    del data[missing]
    r = client.post(URL, json=data)
    assert r.status_code == 400 and r.json()["code"] == "BT-LIC-0400"
    assert missing in r.json()["detail"]
    assert count(ctx, User) == 0


@pytest.mark.parametrize("email", ["plainaddress", "a@", "@example.com", "a b@example.com", "a@example..com",
                                   "x" * 250 + "@example.com", ""])
def test_03_invalid_email(client, ctx, email):
    r = client.post(URL, json=body(email))
    assert r.status_code == 400 and r.json()["code"] == "BT-LIC-0400"
    assert count(ctx, User) == 0


@pytest.mark.parametrize("password", ["short", "123456789", "x" * 257, 12345678901])
def test_04_password_policy(client, ctx, password):
    r = client.post(URL, json=body(password=password))
    assert r.status_code == 400 and r.json()["code"] == "BT-LIC-0400"
    assert count(ctx, User) == 0


def test_04b_long_passphrase_is_kept_whole(api, ctx):
    """256-character passphrase accepted; no silent truncation (a 255-character prefix must not sign in)."""
    phrase = "ม้าลายกินหญ้า-correct-horse-" * 10
    phrase = phrase[:256]
    email = "long.pass@example.com"
    assert api.c.post(URL, json=body(email, password=phrase)).status_code == 202
    api.c.post("/v1/accounts/verify-email", json={"token": api.outbox_token(email)})
    assert api.c.post("/v1/auth/token", json={"email": email, "password": phrase}).status_code == 200
    assert api.c.post("/v1/auth/token", json={"email": email, "password": phrase[:255]}).status_code == 401


def test_05_duplicate_email_creates_no_second_account(client, ctx):
    assert client.post(URL, json=body()).status_code == 202
    again = client.post(URL, json=body(name="Someone Else", organization="Other Org"))
    assert again.status_code == 202 and again.content == b""
    assert count(ctx, User) == 1
    assert count(ctx, Organization) == 1  # the duplicate did not create an organisation either
    assert user_row(ctx, "new.user@example.com").name == "Sample User"  # first registration not overwritten


def test_06_email_case_is_normalised(client, ctx):
    assert client.post(URL, json=body("  Mixed.Case@Example.COM ".strip())).status_code == 202
    assert client.post(URL, json=body("mixed.case@example.com")).status_code == 202
    assert client.post(URL, json=body("MIXED.CASE@EXAMPLE.COM")).status_code == 202
    assert count(ctx, User) == 1
    assert user_row(ctx, "mixed.case@example.com").email == "mixed.case@example.com"


def test_07_optional_fields_are_stored(client, ctx):
    r = client.post(URL, json=body(organization="Example Farm Co.", marketing_opt_in=True))
    assert r.status_code == 202
    user = user_row(ctx, "new.user@example.com")
    assert user.marketing_opt_in is True
    with ctx.db.session() as s:
        org = s.execute(select(Organization).join(Membership).where(Membership.user_id == user.id)).scalar_one()
        assert org.name == "Example Farm Co."


def test_08_without_optional_fields(client, ctx):
    assert client.post(URL, json=body()).status_code == 202
    user = user_row(ctx, "new.user@example.com")
    assert user.marketing_opt_in is False  # opt-in is never assumed
    with ctx.db.session() as s:
        role = s.execute(select(Membership.role).where(Membership.user_id == user.id)).scalar_one()
    assert role == "org_owner"  # owner of the user's own organisation only — never a staff role


def test_09_new_account_is_pending_verification(api, ctx):
    """PENDING_VERIFICATION = status 'active' + email_verified_at NULL (USER_REGISTRATION_SPEC §4)."""
    email = api.register(verify=False)
    user = user_row(ctx, email)
    assert user.status == "active" and user.email_verified_at is None
    # pending accounts cannot sign in, so they cannot reach protected resources or get a licence
    r = api.c.post("/v1/auth/token", json={"email": email, "password": PASSWORD})
    assert r.status_code == 403 and r.json()["code"] == "BT-LIC-1403"
    assert count(ctx, License) == 0 and count(ctx, Activation) == 0
    assert count(ctx, StaffRole) == 0


def test_10_account_persists_after_restart(client, ctx):
    assert client.post(URL, json=body()).status_code == 202
    url = ctx.settings.database_url
    ctx.db.engine.dispose()  # "stop" the service
    restarted = AppContext(settings=ctx.settings, db=Database(url))
    try:
        with TestClient(create_app(ctx=restarted), raise_server_exceptions=False) as c2:
            with restarted.db.session() as s:
                mail = s.execute(select(EmailOutbox.body).where(EmailOutbox.to_addr == "new.user@example.com")).scalar_one()
            token = mail.split("?token=")[1].split()[0]
            assert c2.post("/v1/accounts/verify-email", json={"token": token}).status_code == 204
            r = c2.post("/v1/auth/token", json={"email": "new.user@example.com", "password": PASSWORD})
            assert r.status_code == 200  # the stored password hash survived the restart
    finally:
        restarted.db.engine.dispose()


# ------------------------------------------------------------------ security


@pytest.mark.parametrize("field,value", [
    ("name", "Robert'); DROP TABLE users;--"),
    ("organization", "x' OR '1'='1"),
    ("email", "o'brien+test@example.com"),
])
def test_11_sql_injection_is_stored_as_text(client, ctx, field, value):
    data = body("sqli@example.com") if field != "email" else body(value)
    if field != "email":
        data[field] = value
    assert client.post(URL, json=data).status_code == 202
    assert count(ctx, User) == 1  # table intact, exactly one row
    with ctx.db.session() as s:
        stored = {"name": s.execute(select(User.name)).scalar_one(), "email": s.execute(select(User.email)).scalar_one(),
                  "organization": s.execute(select(Organization.name)).scalar_one()}
    assert stored[field] == value


@pytest.mark.parametrize("field,value", [
    # 12 mass assignment / 13 admin role / 14 activation / 15 licence entitlement
    ("id", "00000000-0000-0000-0000-000000000001"),
    ("password_hash", "$argon2id$v=19$m=65536,t=3,p=2$fake"),
    ("is_admin", True), ("role", "bt_admin"), ("roles", ["bt_admin"]), ("staff_role", "bt_admin"),
    ("membership_role", "org_admin"),
    ("status", "active"), ("account_status", "ACTIVE"), ("email_verified", True),
    ("email_verified_at", "2026-01-01T00:00:00Z"), ("failed_logins", 0), ("mfa_secret_enc", "x"),
    ("license", {"edition": "professional"}), ("license_key", "BT-XXXX"), ("edition", "professional"),
    ("entitlements", ["train.export"]), ("features", ["*"]), ("expires_at", "2099-01-01T00:00:00Z"),
    ("device_limit", 99), ("seats", 99), ("organization_id", "00000000-0000-0000-0000-000000000001"),
])
def test_12_to_15_server_controlled_fields_are_rejected(client, ctx, field, value):
    r = client.post(URL, json=body(**{field: value}))
    assert r.status_code == 400 and r.json()["code"] == "BT-LIC-0400"
    assert count(ctx, User) == 0 and count(ctx, StaffRole) == 0 and count(ctx, License) == 0


def test_15b_registration_never_creates_a_licence(client, ctx):
    for i in range(3):
        assert client.post(URL, json=body(f"user{i}@example.com")).status_code == 202
    assert count(ctx, License) == 0 and count(ctx, Activation) == 0 and count(ctx, StaffRole) == 0


def test_16_oversized_request(client, ctx):
    big = json.dumps(body(name="x" * (MAX_BODY + 10))).encode()
    r = client.post(URL, content=big, headers={"content-type": "application/json"})
    assert r.status_code == 400 and r.json()["code"] == "BT-LIC-0400"
    for field, size in [("name", 121), ("organization", 201), ("accept_terms_version", 41)]:
        assert client.post(URL, json=body(**{field: "x" * size})).status_code == 400
    assert count(ctx, User) == 0


@pytest.mark.parametrize("raw,ctype", [
    (b'{"email": "a@example.com", "password": ', "application/json"),
    (b"not json at all", "application/json"),
    (b"[]", "application/json"),
    (b'"just a string"', "application/json"),
    (b"email=a@example.com&password=x", "application/x-www-form-urlencoded"),
    (b"\xff\xfe\x00garbage", "application/json"),
])
def test_17_malformed_json(client, ctx, raw, ctype):
    r = client.post(URL, content=raw, headers={"content-type": ctype})
    assert r.status_code == 400
    assert r.headers["content-type"].startswith("application/problem+json")
    assert "Traceback" not in r.text
    assert count(ctx, User) == 0


def test_18_response_contains_no_sensitive_data(client):
    for r in (client.post(URL, json=body()), client.post(URL, json=body())):
        assert r.content == b""
        blob = (r.text + json.dumps(dict(r.headers))).lower()
        assert PASSWORD not in blob and "argon2" not in blob and "hash" not in blob
    r = client.post(URL, json=body(password="short"))
    assert PASSWORD not in r.text and "short" not in r.text  # validation detail never echoes the input
    assert "Traceback" not in r.text and "sqlalchemy" not in r.text.lower()


def test_19_password_not_in_logs_or_tables(client, ctx, caplog):
    caplog.set_level(logging.DEBUG)
    secret = "unique-secret-passphrase-4471"
    assert client.post(URL, json=body(password=secret)).status_code == 202
    assert client.post(URL, json=body(password=secret)).status_code == 202  # duplicate path too
    assert client.post(URL, json=body(password=secret, role="bt_admin")).status_code == 400  # error path too
    fmt = JsonFormatter()
    logged = "\n".join(fmt.format(rec) for rec in caplog.records) + caplog.text
    assert caplog.records, "expected request logs"
    assert secret not in logged
    with ctx.db.session() as s:
        rows = [*s.execute(select(AuditLog.detail, AuditLog.action)).all(), *s.execute(select(EmailOutbox.body)).all(),
                *s.execute(select(User.password_hash, User.name, User.email)).all()]
    assert secret not in json.dumps([list(map(str, r)) for r in rows], ensure_ascii=False)


def test_20_new_and_existing_email_look_the_same(client):
    assert client.post(URL, json=body("taken@example.com")).status_code == 202
    new = client.post(URL, json=body("free@example.com"))
    existing = client.post(URL, json=body("taken@example.com"))
    assert new.status_code == existing.status_code == 202
    assert new.content == existing.content == b""
    skip = {"x-request-id", "date", "content-length"}
    assert {k: v for k, v in new.headers.items() if k not in skip} == \
           {k: v for k, v in existing.headers.items() if k not in skip}


def test_20b_per_email_limit_does_not_reveal_accounts(client, ctx):
    """Repeated sign-ups for one address are limited the same way whether or not it exists (anti mail-bombing)."""
    object.__setattr__(ctx.settings, "trusted_proxy_count", 1)  # each request from its own IP: only the email limit applies

    def post(email: str, i: int) -> int:
        return client.post(URL, json=body(email), headers={"x-forwarded-for": f"198.51.100.{i}"}).status_code

    assert post("victim@example.com", 200) == 202
    taken = [post("victim@example.com", i) for i in range(6)]
    free = [post("nobody.here@example.com", 100 + i) for i in range(7)]
    assert taken[-1] == free[-1] == 429
    assert taken.count(202) + 1 == free.count(202)  # same budget for both addresses
    # verification mails to the existing address are capped by the same budget
    assert count(ctx, EmailOutbox, EmailOutbox.to_addr == "victim@example.com") <= 5


# ------------------------------------------------------------------ concurrency


def test_21_to_23_concurrent_same_email(client, ctx):
    no_limits(ctx)
    n = 8
    barrier = threading.Barrier(n)

    def go(i: int) -> int:
        barrier.wait()
        return client.post(URL, json=body("race@example.com", name=f"Racer {i}")).status_code

    with ThreadPoolExecutor(n) as pool:
        codes = list(pool.map(go, range(n)))
    assert codes == [202] * n, codes  # 22: every caller sees the same answer, none gets a 5xx
    assert count(ctx, User, User.email == "race@example.com") == 1
    # 23: no partial transaction — exactly one organisation and one membership, nothing orphaned
    assert count(ctx, Organization) == 1 and count(ctx, Membership) == 1
    with ctx.db.session() as s:
        orphans = s.execute(select(func.count()).select_from(Organization)
                            .where(~Organization.id.in_(select(Membership.organization_id)))).scalar_one()
    assert orphans == 0


def test_21b_concurrent_different_emails(client, ctx):
    no_limits(ctx)
    with ThreadPoolExecutor(6) as pool:
        codes = list(pool.map(lambda i: client.post(URL, json=body(f"parallel{i}@example.com")).status_code, range(6)))
    assert codes == [202] * 6
    assert count(ctx, User) == 6 and count(ctx, Organization) == 6 and count(ctx, Membership) == 6


# ------------------------------------------------------------------ failure recovery


def test_24_database_down_returns_503(client, ctx):
    good = ctx.db
    bad = Database("postgresql+psycopg://nobody:nothing@127.0.0.1:1/none?connect_timeout=2")
    object.__setattr__(ctx, "db", bad)
    try:
        r = client.post(URL, json=body())
    finally:
        object.__setattr__(ctx, "db", good)
        bad.engine.dispose()
    assert r.status_code == 503 and r.json()["code"] == "BT-LIC-5503"
    assert r.headers.get("retry-after") == "5"
    assert "Traceback" not in r.text and "psycopg" not in r.text and "127.0.0.1" not in r.text
    assert count(ctx, User) == 0


def test_25_to_27_failure_mid_transaction_rolls_back_and_retry_works(client, ctx, monkeypatch):
    real_send = ctx.mailer.send

    def broken_send(*args, **kwargs):
        raise RuntimeError("mail relay exploded with internal details")

    monkeypatch.setattr(ctx.mailer, "send", broken_send)
    r = client.post(URL, json=body())
    assert r.status_code == 500 and r.json()["code"] == "BT-LIC-5500"  # 26: unexpected error → generic problem
    assert "exploded" not in r.text and "Traceback" not in r.text
    # 25: the user, organisation and membership were rolled back together
    assert count(ctx, User) == 0 and count(ctx, Organization) == 0 and count(ctx, Membership) == 0

    monkeypatch.setattr(ctx.mailer, "send", real_send)
    assert client.post(URL, json=body()).status_code == 202  # 27: retry after the failure succeeds
    assert client.post(URL, json=body()).status_code == 202  # 27: retry of a success is harmless
    assert count(ctx, User) == 1 and count(ctx, Organization) == 1


@pytest.mark.postgres
def test_28_failed_migration_leaves_no_partial_schema(tmp_path):
    url = postgres_url()
    if not url:
        pytest.skip("BT_LICENSE_TEST_POSTGRES_URL not set")
    migrate.downgrade(url, "base")
    engine = create_engine(url)
    try:
        with engine.begin() as conn:  # a stray table makes the initial migration fail half way
            conn.execute(text("CREATE TABLE users (stray integer)"))
        with pytest.raises(Exception):  # noqa: B017 - any database error is the failure we want
            migrate.upgrade(url)
        tables = set(inspect(engine).get_table_names()) - {"alembic_version"}
        assert tables == {"users"}, tables  # transactional DDL: nothing from the failed migration remains
        with engine.connect() as conn:
            assert conn.execute(text("SELECT count(*) FROM alembic_version")).scalar_one() == 0  # not marked as applied
        with engine.begin() as conn:  # recovery: remove the cause and run the migration again
            conn.execute(text("DROP TABLE users"))
        migrate.upgrade(url)
        assert {"users", "organizations", "memberships", "licenses"} <= set(inspect(engine).get_table_names())
        migrate.downgrade(url, "base")
        assert set(inspect(engine).get_table_names()) <= {"alembic_version"}
    finally:
        with engine.begin() as conn:  # never leave the shared test database broken for the next test
            conn.execute(text("DROP TABLE IF EXISTS users CASCADE"))
        engine.dispose()
