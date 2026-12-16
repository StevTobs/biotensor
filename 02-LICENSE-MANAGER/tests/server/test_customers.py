"""Customer management in the admin console (BT-06.01.01). All data is synthetic (example.com, "Sample" names)."""
from __future__ import annotations

import csv
import io
import logging
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
import yaml
from jsonschema import Draft202012Validator, FormatChecker
from sqlalchemy import delete, select

from bt_license_server.models import AuditLog, Membership, Organization, StaffRole, User
from bt_license_server.services import privacy

from ..conftest import Device

CONTRACTS = Path(__file__).resolve().parents[3] / "07-SHARED" / "api-contracts"
URL = "/v1/admin/customers"


def _customer(api, organization: str = "Sample Customer Co", verify: bool = True) -> tuple[str, str]:
    """Register a customer on the 'website'; returns (email, organization_id)."""
    email = api.register(organization=organization, verify=verify)
    with api.ctx.db.session() as s:
        org_id = s.execute(select(Membership.organization_id).join(User, User.id == Membership.user_id)
                           .where(User.email == email)).scalar_one()
    return email, str(org_id)


def _patch(api, org_id: str, csrf: dict, body: dict, key: str | None = None):
    headers = {**csrf, **({"Idempotency-Key": key} if key else {})}
    return api.c.patch(f"{URL}/{org_id}", headers=headers, json=body)


def _audits(api, org_id: str, action: str = "customer.update") -> list[AuditLog]:
    with api.ctx.db.session() as s:
        return list(s.execute(select(AuditLog).where(AuditLog.target_id == org_id, AuditLog.action == action)).scalars())


# ------------------------------------------------------------------ access control


def test_no_session_is_401_and_customer_token_is_not_admin(api):
    _, org = _customer(api)
    paths = (URL, f"{URL}/{org}", "/v1/admin/reports/customers.csv")
    for path in paths:
        assert api.c.get(path).status_code == 401, path
    assert api.c.patch(f"{URL}/{org}", json={"version": 1, "name": "X"}).status_code == 401
    _, auth = api.user()  # a website customer with a valid bearer token
    for path in paths:
        assert api.c.get(path, headers=auth).status_code == 401, path


def test_role_matrix(api):
    _, org = _customer(api)
    for role, can_edit in (("bt_admin", True), ("bt_sales", True), ("bt_support", False)):
        csrf = api.admin_login(role)
        assert api.c.get(URL).status_code == 200, role
        detail = api.c.get(f"{URL}/{org}")
        assert detail.status_code == 200, role
        r = _patch(api, org, csrf, {"version": detail.json()["version"], "notes": f"note by {role}"})
        assert r.status_code == (200 if can_edit else 403), role
        assert api.c.get("/v1/admin/reports/customers.csv").status_code == (200 if can_edit else 403), role
    assert r.json()["code"] == "BT-LIC-1404"


def test_staff_without_roles_is_403_and_expired_session_is_401(api):
    _, org = _customer(api)
    api.admin_login("bt_sales")
    with api.ctx.db.session() as s:  # role removed while the session is still open
        s.execute(delete(StaffRole).where(StaffRole.role == "bt_sales"))
    r = api.c.get(f"{URL}/{org}")
    assert r.status_code == 403 and r.json()["code"] == "BT-LIC-1404"

    csrf = api.admin_login("bt_admin")
    api.travel(2 / 24)  # idle longer than the admin session allows
    assert api.c.get(URL).status_code == 401
    r = _patch(api, org, csrf, {"version": 1, "name": "Late edit"})
    assert r.status_code == 401
    with api.ctx.db.session() as s:
        assert s.get(Organization, uuid.UUID(org)).name == "Sample Customer Co"


def test_patch_needs_csrf(api):
    _, org = _customer(api)
    api.admin_login("bt_admin")
    assert api.c.patch(f"{URL}/{org}", json={"version": 1, "name": "X"}).status_code == 403
    assert api.c.patch(f"{URL}/{org}", headers={"X-CSRF-Token": "wrong"}, json={"version": 1, "name": "X"}).status_code == 403


def test_unknown_customer_is_404_problem(api):
    csrf = api.admin_login("bt_admin")
    for oid in (str(uuid.uuid4()), "not-a-uuid"):
        r = api.c.get(f"{URL}/{oid}")
        assert r.status_code == 404 and r.headers["content-type"].startswith("application/problem+json")
        assert r.json()["code"] == "BT-LIC-0404"
        assert _patch(api, oid, csrf, {"version": 1, "name": "X"}).status_code == 404


# ------------------------------------------------------------------ list: backward compatible + filters


def test_list_keeps_bt03_shape_and_adds_fields(api):
    email, org = _customer(api)
    api.admin_login("bt_support")
    body = api.c.get(URL, params={"q": email}).json()
    assert body["total"] == 1
    item = body["items"][0]
    assert {"organization_id", "name", "created_at", "members", "licenses"} <= item.keys()
    assert {"email", "name", "phone", "line_id", "role", "verified"} <= item["members"][0].keys()
    assert item["members"][0]["email"] == email and item["members"][0]["status"] == "active"
    assert item["version"] == 1 and item["read_only"] is False and item["organization_id"] == org


def test_filters_and_sort(api):
    _, a = _customer(api, "Alpha Sample")
    with api.ctx.db.session() as s:  # registered three days ago (created_at uses the real clock)
        row = s.get(Organization, uuid.UUID(a))
        row.created_at = row.created_at - timedelta(days=3)
    _, b = _customer(api, "Bravo Sample", verify=False)
    _, auth = api.user()
    api.trial(auth)
    c = api.org_id(auth)
    api.admin_login("bt_sales")

    def ids(**params):
        return [i["organization_id"] for i in api.c.get(URL, params=params).json()["items"]]

    assert ids()[0] == c  # default: newest first, as before
    assert set(ids(has_license="true")) == {c}
    assert c not in ids(has_license="false") and a in ids(has_license="false")
    assert b in ids(verified="false") and b not in ids(verified="true")
    today = datetime.now(UTC).date().isoformat()
    assert a not in ids(created_from=today) and b in ids(created_from=today)
    yesterday = (datetime.now(UTC) - timedelta(days=1)).date().isoformat()
    assert a in ids(created_to=yesterday) and b not in ids(created_to=yesterday)
    names = [i["name"] for i in api.c.get(URL, params={"sort": "name"}).json()["items"]]
    assert names == sorted(names)
    assert ids(sort="created_at")[0] == a
    page = api.c.get(URL, params={"limit": 1, "offset": 1, "sort": "name"}).json()
    assert page["total"] == 3 and len(page["items"]) == 1


@pytest.mark.parametrize("params", [
    {"has_license": "maybe"}, {"verified": "2"}, {"created_from": "2026-13-01"}, {"created_to": "yesterday"},
    {"created_from": "2026-12-10", "created_to": "2026-12-01"}, {"sort": "password_hash"}, {"limit": 0},
    {"limit": 201}, {"offset": -1}, {"q": "x" * 101},
])
def test_bad_list_parameters_are_400(api, params):
    api.admin_login("bt_admin")
    r = api.c.get(URL, params=params)
    assert r.status_code == 400 and r.json()["code"] == "BT-LIC-0400", params


def test_search_with_special_characters_is_literal(api):
    _, odd = _customer(api, "100% Fish_Co's Farm (sample)")
    _, plain = _customer(api, "Plain Sample Farm")
    api.admin_login("bt_admin")
    for q in ("100%", "Fish_Co", "Co's", "%", "_", "'"):
        found = [i["organization_id"] for i in api.c.get(URL, params={"q": q}).json()["items"]]
        assert found == [odd], q
    for q in ("' OR '1'='1", "\\", "%%", "a_b"):
        assert api.c.get(URL, params={"q": q}).json()["total"] == 0, q
    assert plain


# ------------------------------------------------------------------ detail


def test_detail_summarises_licences_activations_downloads(api, sample_release):
    email, auth = api.user()
    lic = api.trial(auth)
    api.activate(auth, lic["license_id"], Device())
    link = api.c.post("/v1/downloads", headers=auth, json={"product": "vision-forge", "version": "0.1.0"})
    assert link.status_code == 201
    token = link.json()["url"].rsplit("/", 1)[1]
    r = api.c.get(f"/v1/downloads/{token}", follow_redirects=False)  # gateway sends the file (BT-03.01.51)
    assert r.status_code == 200 and "X-Accel-Redirect" in r.headers
    org = api.org_id(auth)
    api.admin_login("bt_support")
    d = api.c.get(f"{URL}/{org}").json()
    assert d["members"][0]["email"] == email and d["members"][0]["registered_at"]
    assert d["licenses"]["total"] == 1 and d["licenses"]["items"][0]["license_id"] == lic["license_id"]
    assert d["licenses"]["by_status"] == {"active": 1} and d["licenses"]["next_expiry"]
    assert d["activations"]["active"] == 1 and d["activations"]["recent"][0]["status"] == "active"
    assert d["downloads"]["last_30d"] == 1 and d["downloads"]["recent"][0]["version"] == "0.1.0"
    assert d["notes"] is None and d["version"] == 1 and d["read_only"] is False


def test_detail_matches_contract_schema(api):
    _, auth = api.user()
    api.trial(auth)
    org = api.org_id(auth)
    api.admin_login("bt_admin")
    doc = yaml.safe_load((CONTRACTS / "license-api.openapi.yaml").read_text(encoding="utf-8"))
    for name, body in (("CustomerDetail", api.c.get(f"{URL}/{org}").json()),
                       ("CustomerSummary", api.c.get(URL).json()["items"][0])):
        schema = {"$ref": f"#/components/schemas/{name}", "components": doc["components"]}
        errs = [e.message for e in Draft202012Validator(schema, format_checker=FormatChecker()).iter_errors(body)]
        assert errs == [], (name, errs)


def test_no_secret_in_responses(api):
    email, org = _customer(api)
    csrf = api.admin_login("bt_admin")
    with api.ctx.db.session() as s:
        u = s.execute(select(User).where(User.email == email)).scalar_one()
        secrets = [u.password_hash]
    texts = [api.c.get(URL).text, api.c.get(f"{URL}/{org}").text,
             _patch(api, org, csrf, {"version": 1, "notes": "sample note"}).text,
             api.c.get("/v1/admin/reports/customers.csv").text]
    for t in texts:
        assert not any(word in t.lower() for word in ("password", "mfa", "token", "csrf")), t[:200]
        assert not any(secret in t for secret in secrets)


# ------------------------------------------------------------------ edit, concurrency, idempotency, audit


def test_edit_name_and_notes_is_audited(api):
    _, org = _customer(api)
    csrf = api.admin_login("bt_sales")
    r = _patch(api, org, csrf, {"version": 1, "name": "  Sample Renamed Co  ", "notes": "Follow up in Q1 (sample)"})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["name"] == "Sample Renamed Co" and d["notes"] == "Follow up in Q1 (sample)"
    assert d["version"] == 2 and d["updated_at"]
    [rec] = _audits(api, org)
    assert rec.actor_user_id is not None and rec.request_id
    assert rec.detail["changes"]["name"] == {"before": "Sample Customer Co", "after": "Sample Renamed Co"}
    assert rec.detail["changes"]["notes"] == {"changed": True, "before_length": 0, "after_length": 24}
    assert "Follow up" not in str(rec.detail)  # the free-text note itself is not copied into the audit log
    assert rec.detail["version"] == {"before": 1, "after": 2}
    # visible on the existing audit page
    # clear the note
    assert _patch(api, org, csrf, {"version": 2, "notes": ""}).json()["notes"] is None
    api.admin_login("bt_admin")
    items = api.c.get("/v1/admin/audit", params={"target_id": org}).json()["items"]
    assert [i["action"] for i in items] == ["customer.update", "customer.update"]
    assert items[0]["actor"].startswith("staff-")


def test_concurrent_edit_is_409_not_silent_overwrite(api):
    _, org = _customer(api)
    alice = api.admin_login("bt_admin")
    v = api.c.get(f"{URL}/{org}").json()["version"]
    assert _patch(api, org, alice, {"version": v, "name": "Edited by first staff"}).status_code == 200
    bob = api.admin_login("bt_sales")  # read the same version before the first save landed
    r = _patch(api, org, bob, {"version": v, "name": "Edited by second staff"})
    assert r.status_code == 409 and r.json()["code"] == "BT-LIC-4429"
    with api.ctx.db.session() as s:
        assert s.get(Organization, uuid.UUID(org)).name == "Edited by first staff"
    assert len(_audits(api, org)) == 1


def test_retry_does_not_repeat_the_change_or_the_audit(api):
    _, org = _customer(api)
    csrf = api.admin_login("bt_admin")
    key = str(uuid.uuid4())
    body = {"version": 1, "name": "Sample Retry Co"}
    first = _patch(api, org, csrf, body, key)
    again = _patch(api, org, csrf, body, key)  # the answer was lost on the network: same request again
    assert first.status_code == again.status_code == 200 and first.json() == again.json()
    assert len(_audits(api, org)) == 1
    other = _patch(api, org, csrf, {"version": 1, "name": "Different"}, key)
    assert other.status_code == 422 and other.json()["code"] == "BT-LIC-0422"
    # same values sent again without a key: nothing changes, no audit, version stays
    same = _patch(api, org, csrf, {"version": 2, "name": "Sample Retry Co"})
    assert same.status_code == 200 and same.json()["version"] == 2
    assert len(_audits(api, org)) == 1
    # a stale retry without a key cannot apply twice
    assert _patch(api, org, csrf, body).status_code == 409


@pytest.mark.parametrize("body", [
    {}, {"name": "No version"}, {"version": 1}, {"version": 0, "name": "X"}, {"version": "1x", "name": "X"},
    {"version": 1, "name": ""}, {"version": 1, "name": "   "}, {"version": 1, "name": None},
    {"version": 1, "name": "x" * 201}, {"version": 1, "name": "Bad\nname"}, {"version": 1, "name": "Bad\x00"},
    {"version": 1, "notes": "x" * 2001}, {"version": 1, "notes": "bell\x07"}, {"version": 1, "name": 5},
    {"version": 1, "name": "X", "organization_id": "other"}, {"version": 1, "status": "closed"},
])
def test_bad_patch_body_is_400(api, body):
    _, org = _customer(api)
    csrf = api.admin_login("bt_admin")
    r = _patch(api, org, csrf, body)
    assert r.status_code == 400 and r.json()["code"] == "BT-LIC-0400", (body, r.text)
    assert _audits(api, org) == []


def test_bad_idempotency_key_is_400(api):
    _, org = _customer(api)
    csrf = api.admin_login("bt_admin")
    assert _patch(api, org, csrf, {"version": 1, "name": "X"}, key="not-a-uuid").status_code == 400


def test_note_and_secrets_stay_out_of_the_log(api, caplog):
    _, org = _customer(api)
    csrf = api.admin_login("bt_admin")
    with caplog.at_level(logging.DEBUG):
        _patch(api, org, csrf, {"version": 1, "notes": "Sample private note 7781"})
    assert "7781" not in caplog.text and csrf["X-CSRF-Token"] not in caplog.text


# ------------------------------------------------------------------ closed / anonymised accounts


def _add_member(api, org: str, email: str, role: str = "org_member") -> None:
    with api.ctx.db.session() as s:
        uid = s.execute(select(User.id).where(User.email == email)).scalar_one()
        s.add(Membership(user_id=uid, organization_id=uuid.UUID(org), role=role))


def test_closed_member_is_hidden_and_not_searchable(api):
    _, org = _customer(api, "Sample Team Co")
    leaver = api.register(organization="Leaver Own Org")
    _add_member(api, org, leaver)
    with api.ctx.db.session() as s:
        privacy.close_account(api.ctx, s, leaver, reason="sample closure")
    csrf = api.admin_login("bt_admin")
    members = api.c.get(f"{URL}/{org}").json()["members"]
    closed = [m for m in members if m["status"] == "closed"]
    assert len(closed) == 1
    assert closed[0]["email"] is None and closed[0]["name"] is None and closed[0]["phone"] is None
    assert leaver not in api.c.get(f"{URL}/{org}").text and leaver not in api.c.get(URL).text
    assert api.c.get(URL, params={"q": leaver}).json()["total"] == 0
    assert leaver not in api.c.get("/v1/admin/reports/customers.csv").text
    # the closed person's own organization has no open account left: read-only
    own = api.c.get(URL, params={"q": "Leaver Own Org"}).json()["items"][0]
    assert own["read_only"] is True
    r = _patch(api, own["organization_id"], csrf, {"version": 1, "name": "Changed"})
    assert r.status_code == 409 and r.json()["code"] == "BT-LIC-4429"
    # the team organization still has an open account and stays editable
    assert _patch(api, org, csrf, {"version": 1, "notes": "ok"}).status_code == 200


def test_anonymised_customer_with_paid_licence_is_read_only(api):
    email, auth = api.user()
    org = api.org_id(auth)
    csrf = api.admin_login("bt_admin")
    r = api.c.post("/v1/admin/licenses", headers={**csrf, "Idempotency-Key": str(uuid.uuid4())}, json={
        "organization_id": org, "product": "vision-forge", "edition": "professional", "seats": 1, "term": "annual"})
    assert r.status_code == 201
    with api.ctx.db.session() as s:  # what the retention job does once the closed account is due (Privacy 6)
        user = s.execute(select(User).where(User.email == email)).scalar_one()
        user.status = "closed"
        privacy._anonymise(api.ctx, s, user, privacy.RetentionReport(dry_run=False))
    d = api.c.get(f"{URL}/{org}").json()  # organization kept for the paid licence, no member left
    assert d["members"] == [] and d["read_only"] is True and d["licenses"]["total"] == 1
    assert email not in api.c.get(f"{URL}/{org}").text
    assert _patch(api, org, csrf, {"version": d["version"], "name": "X"}).status_code == 409


# ------------------------------------------------------------------ CSV


def test_csv_report_is_safe_and_filtered(api):
    _, evil = _customer(api, "=HYPERLINK(\"http://example.invalid\",\"x\") sample")
    _, plus = _customer(api, "+cmd sample")
    _, auth = api.user()
    api.trial(auth)
    licensed = api.org_id(auth)
    csrf = api.admin_login("bt_sales")
    _patch(api, evil, csrf, {"version": 1, "notes": "SECRET-NOTE-sample"})
    r = api.c.get("/v1/admin/reports/customers.csv")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    assert "attachment" in r.headers["content-disposition"]
    text = r.content.decode("utf-8-sig")
    rows = list(csv.DictReader(io.StringIO(text)))
    by_id = {row["organization_id"]: row for row in rows}
    assert by_id[evil]["organization"].startswith("'=") and by_id[plus]["organization"].startswith("'+")
    assert "SECRET-NOTE" not in text and "password" not in text.lower()
    assert by_id[licensed]["licenses_total"] == "1"
    assert by_id[licensed]["licenses_active"] == "0"  # trial not started until the first activation
    filtered = api.c.get("/v1/admin/reports/customers.csv", params={"has_license": "true"}).content.decode("utf-8-sig")
    assert [row["organization_id"] for row in csv.DictReader(io.StringIO(filtered))] == [licensed]
    exports = _audits(api, "customers.csv", "admin.report_export")
    assert len(exports) == 2 and exports[1].detail["filters"] == {"has_license": True}
    assert api.c.get("/v1/admin/reports/customers.csv", params={"sort": "nope"}).status_code == 400


# ------------------------------------------------------------------ migration 0008


def _roundtrip(url: str) -> None:
    from sqlalchemy import inspect, text

    from bt_license_server import migrate
    from bt_license_server.db import make_engine

    migrate.upgrade(url)
    engine = make_engine(url)  # same settings as the app and the migrations (SQLite: foreign keys on)
    try:
        sqlite = url.startswith("sqlite")
        org_id, user_id = (uuid.uuid4().hex, uuid.uuid4().hex) if sqlite else (str(uuid.uuid4()), str(uuid.uuid4()))
        with engine.begin() as conn:  # an organization that other tables refer to (foreign keys on)
            conn.execute(text("INSERT INTO organizations (id, name, created_at, notes, version) "
                              "VALUES (:id, 'Sample Migration Org', CURRENT_TIMESTAMP, 'n', 3)"), {"id": org_id})
            conn.execute(text("INSERT INTO users (id, email, password_hash, name, accepted_terms_version, "
                              "marketing_opt_in, status, failed_logins, created_at) VALUES (:u, 'mig@example.com', "
                              "'x', 'Sample', 't', false, 'active', 0, CURRENT_TIMESTAMP)"), {"u": user_id})
            conn.execute(text("INSERT INTO memberships (user_id, organization_id, role) VALUES (:u, :o, 'org_owner')"),
                         {"u": user_id, "o": org_id})
            if sqlite:
                assert conn.execute(text("PRAGMA foreign_keys")).scalar_one() == 1
        migrate.downgrade(url, "0007")
        cols = {c["name"] for c in inspect(engine).get_columns("organizations")}
        assert cols == {"id", "name", "created_at"}
        migrate.upgrade(url)
        cols = {c["name"]: c for c in inspect(engine).get_columns("organizations")}
        assert {"notes", "version", "updated_at"} <= cols.keys()
        with engine.connect() as conn:  # existing rows survive and start at version 1
            assert conn.execute(text("SELECT name, version, notes FROM organizations")).one() == ("Sample Migration Org", 1, None)
    finally:
        engine.dispose()


def test_migration_0008_upgrade_downgrade_upgrade_sqlite(tmp_path):
    _roundtrip(f"sqlite:///{(tmp_path / 'm.db').as_posix()}")


@pytest.mark.postgres
def test_migration_0008_upgrade_downgrade_upgrade_postgres():
    from bt_license_server import migrate

    from ..conftest import postgres_url, reset_postgres

    url = postgres_url()
    if not url:
        pytest.skip("BT_LICENSE_TEST_POSTGRES_URL not set")
    reset_postgres(url)
    try:
        _roundtrip(url)
    finally:
        migrate.downgrade(url, "base")
