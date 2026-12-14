"""Lite trial 7 days by default; bt_admin may set any length (owner 2026-12-13). Synthetic test data only."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta

import pytest
from sqlalchemy import select

from bt_license_client import LicenseClient, MemoryStore, State
from bt_license_server import keys as server_keys
from bt_license_server.models import AuditLog

from ..conftest import PASSWORD, Device


def iso(v: str | datetime) -> datetime:
    return v if isinstance(v, datetime) else datetime.fromisoformat(v.replace("Z", "+00:00"))


def _patch(api, csrf, lic_id, **body):
    return api.c.patch(f"/v1/admin/licenses/{lic_id}", headers=csrf, json=body)


def _mine(api, auth):
    return api.c.get("/v1/me/licenses", headers=auth).json()[0]


def _started_trial(api):
    email, auth = api.user()
    lic = api.trial(auth)
    lease = api.activate(auth, lic["license_id"], Device()).json()["lease"]
    return email, auth, lic, lease


def test_new_trial_expires_7_days_after_first_activation(api):
    email, auth, _, lease = _started_trial(api)
    started = _mine(api, auth)
    assert iso(started["expires_at"]) - iso(started["starts_at"]) == timedelta(days=7)
    assert iso(lease["license_expires_at"]) - iso(lease["issued_at"]) == timedelta(days=7)
    api.travel(7.01)
    assert _mine(api, api.login(email))["status"] == "expired"


@pytest.mark.parametrize("days", [30, 45, 365])
def test_admin_sets_started_trial_to_30_or_more_days(api, days):
    _, auth, lic, _ = _started_trial(api)
    csrf = api.admin_login("bt_admin")
    r = _patch(api, csrf, lic["license_id"], trial_days=days, reason="sample customer request")
    assert r.status_code == 200, r.text
    assert r.json()["trial_days"] == days
    started = _mine(api, auth)
    assert iso(started["expires_at"]) - iso(started["starts_at"]) == timedelta(days=days)


def test_admin_extends_trial_after_it_expired(api):
    email, _, lic, _ = _started_trial(api)
    api.travel(10)
    auth = api.login(email)
    assert _mine(api, auth)["status"] == "expired"
    csrf = api.admin_login("bt_admin")
    assert _patch(api, csrf, lic["license_id"], trial_days=30).status_code == 200
    assert _mine(api, auth)["status"] == "active"


def test_admin_sets_expires_at_on_started_trial(api):
    _, auth, lic, _ = _started_trial(api)
    started = iso(_mine(api, auth)["starts_at"])
    csrf = api.admin_login("bt_admin")
    r = _patch(api, csrf, lic["license_id"], expires_at=(started + timedelta(days=60)).isoformat(), reason="sample")
    assert r.status_code == 200 and r.json()["trial_days"] == 60


@pytest.mark.parametrize("delta", [timedelta(0), -timedelta(days=1), timedelta(days=366)])
def test_expires_at_before_start_or_too_long_refused(api, delta):
    _, auth, lic, _ = _started_trial(api)
    started = iso(_mine(api, auth)["starts_at"])
    csrf = api.admin_login("bt_admin")
    r = _patch(api, csrf, lic["license_id"], expires_at=(started + delta).isoformat())
    assert r.status_code == 400, r.text
    assert iso(_mine(api, auth)["expires_at"]) - started == timedelta(days=7)


@pytest.mark.parametrize("days", [0, -1, 366])
def test_trial_days_out_of_range_refused(api, days):
    _, _, lic, _ = _started_trial(api)
    csrf = api.admin_login("bt_admin")
    assert _patch(api, csrf, lic["license_id"], trial_days=days).status_code == 400


def test_extension_before_start_applies_at_first_activation(api):
    email, auth = api.user()
    lic = api.trial(auth)
    csrf = api.admin_login("bt_admin")
    r = _patch(api, csrf, lic["license_id"], trial_days=30)
    assert r.status_code == 200 and r.json()["expires_at"] is None and r.json()["trial_days"] == 30
    lease = api.activate(api.login(email), lic["license_id"], Device()).json()["lease"]
    assert iso(lease["license_expires_at"]) - iso(lease["issued_at"]) == timedelta(days=30)


def test_not_started_trial_refuses_expires_at(api):
    _, auth = api.user()
    lic = api.trial(auth)
    csrf = api.admin_login("bt_admin")
    r = _patch(api, csrf, lic["license_id"], expires_at="2027-06-01T00:00:00Z")
    assert r.status_code == 409


def test_both_fields_at_once_refused(api):
    _, _, lic, _ = _started_trial(api)
    csrf = api.admin_login("bt_admin")
    assert _patch(api, csrf, lic["license_id"], trial_days=30, expires_at="2027-06-01T00:00:00Z").status_code == 400


@pytest.mark.parametrize("role", ["bt_sales", "bt_support"])
def test_only_bt_admin_changes_trial_length(api, role):
    _, _, lic, _ = _started_trial(api)
    csrf = api.admin_login(role)
    assert _patch(api, csrf, lic["license_id"], trial_days=30).status_code == 403


def test_customer_cannot_extend_own_trial(api):
    _, auth, lic, _ = _started_trial(api)
    assert api.c.patch(f"/v1/admin/licenses/{lic['license_id']}", headers=auth, json={"trial_days": 30}).status_code in (401, 403)
    r = api.c.patch("/v1/me", headers=auth, json={"trial_days": 30})
    assert r.status_code == 400


def test_trial_days_not_allowed_on_paid_licence(api):
    _, auth = api.user()
    csrf = api.admin_login("bt_admin")
    r = api.c.post("/v1/admin/licenses", headers={**csrf, "Idempotency-Key": str(uuid.uuid4())},
                   json={"organization_id": api.org_id(auth), "product": "vision-forge", "edition": "professional",
                         "seats": 1, "term": "annual", "order_reference": "SAMPLE-ORDER-1"})
    r = _patch(api, csrf, r.json()["license_id"], trial_days=30)
    assert r.status_code == 422 and r.json()["code"] == "BT-LIC-4423"


def test_every_change_is_audited_with_before_and_after(api):
    _, _, lic, _ = _started_trial(api)
    csrf = api.admin_login("bt_admin")
    _patch(api, csrf, lic["license_id"], trial_days=30, reason="sample")
    with api.ctx.db.session() as s:
        row = s.execute(select(AuditLog).where(AuditLog.action == "license.update",
                                               AuditLog.target_id == lic["license_id"])).scalar_one()
        assert row.actor_user_id is not None and row.detail["actions"] == ["trial_length"]
        assert row.detail["before"]["trial_days"] is None and row.detail["after"]["trial_days"] == 30
        assert row.detail["before"]["expires_at"] != row.detail["after"]["expires_at"]


def test_sdk_picks_up_extension_after_trial_ended(api, ctx):
    from ..sdk.test_client import DeviceClock, components
    with ctx.db.session() as s:
        k = server_keys.active_key(s)
        pinned = {k.key_id: k.public_key}
    email = api.register()
    client = LicenseClient(base_url="http://testserver", product="vision-forge", app_version="0.1.0",
                           store=MemoryStore(), pinned_keys=pinned, http=api.c, clock=DeviceClock(ctx),
                           components=components(), os_name="Test OS")
    client.sign_in(email, PASSWORD)
    lic = client.start_trial()
    st = client.activate(lic["license_id"], label="Sample PC")
    assert st.license_expires_at - st.refresh_after <= timedelta(0)
    api.travel(8)
    st = client.ensure_fresh()
    assert st.state == State.EXPIRED and st.reason == "licence ended"
    csrf = api.admin_login("bt_admin")
    assert _patch(api, csrf, lic["license_id"], trial_days=30).status_code == 200
    assert client.ensure_fresh().state == State.EXPIRED  # checked less than a day ago: no new request yet
    api.travel(1.01)
    st = client.ensure_fresh()
    assert st.state == State.ACTIVE
    started = iso(_mine(api, api.login(email))["starts_at"])
    assert st.license_expires_at - started == timedelta(days=30)


def test_migration_keeps_90_days_for_trials_issued_before_the_change(tmp_path):
    """Trials issued under the 90-day rule and not started yet keep 90 days (owner decides later, F-2)."""
    from sqlalchemy import create_engine, text

    from bt_license_server import migrate
    url = f"sqlite:///{(tmp_path / 'm.db').as_posix()}"
    migrate.upgrade(url, "0005")
    eng = create_engine(url)
    with eng.begin() as c:
        for term, started in (("trial", None), ("trial", "2026-12-01 00:00:00"), ("annual", "2026-12-01 00:00:00")):
            org = uuid.uuid4().hex  # one trial per organization (unique index)
            c.execute(text("INSERT INTO organizations (id, name, created_at) VALUES (:i, 'Sample Org', CURRENT_TIMESTAMP)"),
                      {"i": org})
            c.execute(text("INSERT INTO licenses (id, organization_id, product, edition, term, seats, status, starts_at, "
                           "custom_entitlements, catalog_version, created_at, updated_at) VALUES (:i, :o, 'vision-forge', "
                           "'lite', :t, 1, 'active', :s, '{}', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"),
                      {"i": uuid.uuid4().hex, "o": org, "t": term, "s": started})
    migrate.upgrade(url)
    with eng.connect() as c:
        rows = c.execute(text("SELECT term, starts_at IS NULL, trial_days FROM licenses ORDER BY starts_at")).all()
    assert sorted(map(tuple, rows), key=str) == sorted([("trial", 1, 90), ("trial", 0, None), ("annual", 0, None)], key=str)
    migrate.downgrade(url, "0005")
    eng.dispose()


@pytest.mark.parametrize(("days", "reason", "status"), [(30, None, 200), (31, None, 400), (31, "  ", 400),
                                                       (31, "sample long pilot", 200), (90, "sample", 200)])
def test_over_30_days_needs_a_reason(api, days, reason, status):
    _, _, lic, _ = _started_trial(api)
    csrf = api.admin_login("bt_admin")
    body = {"trial_days": days} | ({"reason": reason} if reason is not None else {})
    r = _patch(api, csrf, lic["license_id"], **body)
    assert r.status_code == status, r.text
    if status == 400:
        assert "reason" in r.json()["detail"]


def test_expires_at_over_30_days_needs_a_reason(api):
    _, auth, lic, _ = _started_trial(api)
    started = iso(_mine(api, auth)["starts_at"])
    csrf = api.admin_login("bt_admin")
    assert _patch(api, csrf, lic["license_id"], expires_at=(started + timedelta(days=31)).isoformat()).status_code == 400
