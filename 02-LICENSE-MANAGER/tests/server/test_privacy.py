"""Account closure, data retention and PDPA export (Privacy 6-7, Terms 8). Synthetic test data only."""
from __future__ import annotations

import base64
import json
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select, text

from bt_license_server import cli
from bt_license_server.models import (
    Activation,
    AuditLog,
    AuthSession,
    Device,
    EmailOutbox,
    License,
    Membership,
    Organization,
    User,
)
from bt_license_server.services import privacy
from bt_license_server.services.privacy import PrivacyError, close_account, export_user, run_retention

from ..conftest import PASSWORD
from ..conftest import Device as SampleDevice


def _user(api, email):
    with api.ctx.db.session() as s:
        u = s.execute(select(User).where(User.email == email)).scalar_one()
        s.expunge(u)
        return u


def _close(api, email, **kw):
    with api.ctx.db.session() as s:
        return close_account(api.ctx, s, email, reason="sample request from account address", **kw)


def _retention(api, dry_run=False):
    with api.ctx.db.session() as s:
        return run_retention(api.ctx, s, dry_run=dry_run)


def _count(api, model, *where):
    with api.ctx.db.session() as s:
        return s.execute(select(func.count()).select_from(model).where(*where)).scalar_one()


def _issue_paid(api, auth):
    csrf = api.admin_login("bt_sales")
    r = api.c.post("/v1/admin/licenses", headers={**csrf, "Idempotency-Key": str(uuid.uuid4())},
                   json={"organization_id": api.org_id(auth), "product": "vision-forge", "edition": "professional",
                         "seats": 2, "term": "annual", "order_reference": "SAMPLE-ORDER-1"})
    assert r.status_code == 201, r.text
    return r.json()


def _trial_user(api):
    email, auth = api.user()
    lic = api.trial(auth)
    r = api.activate(auth, lic["license_id"], SampleDevice())
    assert r.status_code == 201, r.text
    return email, auth, lic


# ------------------------------------------------------------------ close account


def test_close_account_revokes_everything_and_blocks_login(api):
    email, auth, lic = _trial_user(api)
    out = _close(api, email, staff="sample-staff")
    assert out["status"] == "closed" and out["already_closed"] is False
    assert out["sessions_revoked"] >= 1 and out["trials_ended"] == 1 and out["activations_ended"] == 1
    u = _user(api, email)
    assert u.status == "closed" and u.closed_at is not None
    assert _count(api, AuthSession, AuthSession.user_id == u.id, AuthSession.revoked_at.is_(None)) == 0
    assert _count(api, License, License.id == uuid.UUID(lic["license_id"]), License.status == "revoked") == 1
    assert _count(api, Activation, Activation.user_id == u.id, Activation.status == "active") == 0
    assert api.c.get("/v1/me", headers=auth).status_code == 401
    assert api.c.post("/v1/auth/token", json={"email": email, "password": PASSWORD}).status_code in (401, 403)
    assert _count(api, AuditLog, AuditLog.action == "account.close", AuditLog.target_id == str(u.id)) == 1


def test_close_account_dry_run_changes_nothing(api):
    email, auth, _ = _trial_user(api)
    out = _close(api, email, dry_run=True)
    assert out["dry_run"] is True and out["trials_ended"] == 1
    assert _user(api, email).status == "active"
    assert api.c.get("/v1/me", headers=auth).status_code == 200
    assert _count(api, AuditLog, AuditLog.action == "account.close") == 0


def test_close_account_is_idempotent(api):
    email, _, _ = _trial_user(api)
    first = _close(api, email)
    again = _close(api, email)
    assert again["already_closed"] is True and again["closed_at"] == first["closed_at"]
    assert _count(api, AuditLog, AuditLog.action == "account.close") == 1


def test_close_account_with_paid_licence_is_refused(api):
    email, auth = api.user()
    _issue_paid(api, auth)
    with pytest.raises(PrivacyError) as e:
        _close(api, email)
    assert e.value.blockers and len(e.value.blockers[0]["paid_licenses"]) == 1
    assert _user(api, email).status == "active"
    assert api.c.get("/v1/me", headers=auth).status_code == 200


def test_close_account_owner_of_org_with_other_members_is_refused(api):
    email, auth = api.user()
    other, _ = api.user()
    org = uuid.UUID(api.org_id(auth))
    with api.ctx.db.session() as s:
        s.add(Membership(organization_id=org, user_id=_user(api, other).id, role="org_member"))
    with pytest.raises(PrivacyError) as e:
        _close(api, email)
    assert e.value.blockers[0]["other_members"] == 1
    assert _user(api, email).status == "active"
    # the other member (not an owner) may close their own account
    assert _close(api, other)["status"] == "closed"


def test_close_account_refuses_staff_and_unknown(api):
    staff_email, _ = api.staff()
    with pytest.raises(PrivacyError):
        _close(api, staff_email)
    with pytest.raises(PrivacyError):
        _close(api, "nobody@example.com")


def test_close_account_db_failure_midway_rolls_back(api, monkeypatch):
    email, auth, _ = _trial_user(api)

    def boom(*_a, **_k):
        raise RuntimeError("simulated database failure")
    monkeypatch.setattr(privacy, "audit", boom)
    with pytest.raises(RuntimeError):
        _close(api, email)
    assert _user(api, email).status == "active"
    assert api.c.get("/v1/me", headers=auth).status_code == 200
    assert _count(api, License, License.term == "trial", License.status == "revoked") == 0


# ------------------------------------------------------------------ retention


def test_retention_waits_90_days_then_anonymises(api):
    email, _, lic = _trial_user(api)
    u = _user(api, email)
    _close(api, email)
    api.travel(89)
    assert _retention(api).accounts_anonymised == 0
    api.travel(2)
    dry = _retention(api, dry_run=True)
    assert dry.accounts_anonymised == 1 and dry.trial_licenses_deleted == 1 and dry.organizations_deleted == 1
    assert _user(api, email).status == "closed"  # dry run left everything in place
    rep = _retention(api)
    assert rep.as_dict() | {"dry_run": True, "notes": []} == dry.as_dict() | {"notes": []}
    assert rep.devices_deleted == 1 and rep.activations_deleted == 1
    with api.ctx.db.session() as s:
        row = s.get(User, u.id)
        assert row.status == "deleted" and row.anonymized_at is not None
        assert email not in row.email and row.email.endswith("@deleted.invalid")
        assert row.name == "Deleted user" and row.password_hash == "!" and row.mfa_secret_enc is None
        assert s.get(License, uuid.UUID(lic["license_id"])) is None
        assert s.execute(select(Membership).where(Membership.user_id == u.id)).first() is None
        assert s.execute(select(EmailOutbox).where(EmailOutbox.to_addr == email)).first() is None
    # idempotent
    again = _retention(api)
    assert again.accounts_anonymised == 0 and again.devices_deleted == 0
    # the address is free to register again
    api.register(email)


def test_retention_keeps_paid_licence_records(api):
    email, auth = api.user()
    paid = _issue_paid(api, auth)
    assert api.activate(auth, paid["license_id"], SampleDevice()).status_code == 201
    u = _user(api, email)
    with api.ctx.db.session() as s:  # owner settled the contract by hand, then staff closed the account
        s.get(License, uuid.UUID(paid["license_id"])).status = "revoked"
        row = s.get(User, u.id)
        row.status, row.closed_at = "closed", api.ctx.now() - timedelta(days=91)
    rep = _retention(api)
    assert rep.accounts_anonymised == 1 and rep.paid_licenses_kept == 1 and rep.organizations_deleted == 0
    assert rep.devices_scrubbed + rep.devices_deleted == 1
    with api.ctx.db.session() as s:
        lic = s.get(License, uuid.UUID(paid["license_id"]))
        assert lic is not None and lic.order_reference == "SAMPLE-ORDER-1"
        assert s.get(Organization, lic.organization_id) is not None
        act = s.execute(select(Activation).where(Activation.license_id == lic.id)).scalar_one()
        assert act.user_id is None
        dev = s.get(Device, act.device_id)
        assert dev.label is None and dev.components == {}
        assert s.get(User, u.id).status == "deleted"


def test_retention_deletes_security_log_older_than_one_year(api):
    old = datetime.now(UTC) - timedelta(days=400)
    with api.ctx.db.session() as s:
        for i in range(3):
            s.add(AuditLog(at=old, action="sample.old", target_type="user", target_id=str(i), detail={}))
        s.add(AuditLog(action="sample.recent", target_type="user", target_id="x", detail={}))
    dry = _retention(api, dry_run=True)
    assert dry.audit_rows_deleted == 3
    assert _count(api, AuditLog, AuditLog.action == "sample.old") == 3
    assert _retention(api).audit_rows_deleted == 3
    assert _count(api, AuditLog, AuditLog.action == "sample.old") == 0
    assert _count(api, AuditLog, AuditLog.action == "sample.recent") == 1
    assert _retention(api).audit_rows_deleted == 0


def test_retention_deletes_stale_sessions(api):
    _, auth = api.user()
    api.c.delete("/v1/auth/session", headers=auth)
    api.travel(40)
    assert _retention(api).stale_sessions_deleted >= 1


def test_retention_db_failure_midway_rolls_back(api, monkeypatch):
    email, _, _ = _trial_user(api)
    _close(api, email)
    api.travel(91)
    real = privacy.audit

    def failing(session, action, *a, **k):
        if action == "account.anonymise":
            raise RuntimeError("simulated database failure")
        return real(session, action, *a, **k)
    monkeypatch.setattr(privacy, "audit", failing)
    with pytest.raises(RuntimeError):
        _retention(api)
    u = _user(api, email)
    assert u.status == "closed" and u.email == email
    assert _count(api, License, License.term == "trial") == 1
    monkeypatch.setattr(privacy, "audit", real)
    assert _retention(api).accounts_anonymised == 1


def test_postgres_trigger_still_protects_recent_audit_rows(api):
    if not api.ctx.db.is_postgres:
        pytest.skip("PostgreSQL trigger only (CI runs the suite on PostgreSQL too)")
    with api.ctx.db.session() as s:
        s.add(AuditLog(action="sample.recent", target_type="user", target_id="x", detail={}))
    from sqlalchemy.exc import DBAPIError
    with pytest.raises(DBAPIError), api.ctx.db.session() as s:
        s.execute(text("SET LOCAL bt.audit_retention = 'on'"))
        s.execute(text("DELETE FROM audit_log WHERE action = 'sample.recent'"))
    with pytest.raises(DBAPIError), api.ctx.db.session() as s:  # old rows need the retention switch
        s.execute(text("DELETE FROM audit_log"))
    with pytest.raises(DBAPIError), api.ctx.db.session() as s:
        s.execute(text("UPDATE audit_log SET action = 'x'"))
    assert _count(api, AuditLog, AuditLog.action == "sample.recent") == 1


# ------------------------------------------------------------------ export


def test_export_contains_data_but_no_secrets(api):
    email, _, lic = _trial_user(api)
    with api.ctx.db.session() as s:
        u = s.execute(select(User).where(User.email == email)).scalar_one()
        secret_values = [u.password_hash] + [x for (x,) in s.execute(select(AuthSession.token_hash)
                                                                     .where(AuthSession.user_id == u.id))]
    with api.ctx.db.session() as s:
        data = export_user(api.ctx, s, email)
    blob = json.dumps(data, default=str)
    assert data["account"]["email"] == email and data["account"]["mfa_enabled"] is False
    assert data["licenses"][0]["id"] == lic["license_id"]
    assert len(data["activations"]) == 1 and len(data["devices"]) == 1 and data["license_checks"]
    assert data["organizations"][0]["role"] == "org_owner"
    assert any(r["action"] for r in data["security_log"])
    for word in ("password_hash", "token_hash", "mfa_secret", "refresh_token", "access_token", "private_key"):
        assert word not in blob
    hashes = [secret_values[0]] + [h.hex() for h in secret_values[1:]] + [
        base64.b64encode(h).decode() for h in secret_values[1:]] + [
        base64.urlsafe_b64encode(h).decode().rstrip("=") for h in secret_values[1:]]
    assert len(secret_values) >= 2
    for value in hashes:
        assert value and value not in blob


def test_export_staff_mfa_secret_not_included(api):
    email, secret = api.staff()
    with api.ctx.db.session() as s:
        data = export_user(api.ctx, s, email)
    assert data["account"]["mfa_enabled"] is True and secret not in json.dumps(data, default=str)


# ------------------------------------------------------------------ CLI


@pytest.fixture
def cli_ctx(api, monkeypatch):
    monkeypatch.setattr(cli, "_ctx", lambda: api.ctx)
    return api


def test_cli_close_retention_export(cli_ctx, capsys, tmp_path):
    api = cli_ctx
    email, _, _ = _trial_user(api)
    assert cli.main(["close-account", "--email", email, "--reason", "sample", "--dry-run"]) == 0
    assert json.loads(capsys.readouterr().out)["dry_run"] is True
    assert _user(api, email).status == "active"
    assert cli.main(["close-account", "--email", email, "--reason", "sample"]) == 0
    capsys.readouterr()
    assert _user(api, email).status == "closed"
    api.travel(91)
    assert cli.main(["retention", "--dry-run"]) == 0
    assert json.loads(capsys.readouterr().out)["accounts_anonymised"] == 1
    assert _user(api, email).status == "closed"
    assert cli.main(["retention"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["accounts_anonymised"] == 1 and "housekeeping" in out
    other, _ = api.user()
    target = tmp_path / "export.json"
    assert cli.main(["export-user", "--email", other, "--output", str(target)]) == 0
    assert json.loads(target.read_text(encoding="utf-8"))["account"]["email"] == other


def test_cli_export_refuses_to_overwrite(cli_ctx, tmp_path):
    other, _ = cli_ctx.user()
    target = tmp_path / "export.json"
    target.write_text("keep", encoding="utf-8")
    with pytest.raises(FileExistsError):
        cli.main(["export-user", "--email", other, "--output", str(target)])
    assert target.read_text(encoding="utf-8") == "keep"


def test_cli_close_refused_exit_code(cli_ctx, capsys):
    email, auth = cli_ctx.user()
    _issue_paid(cli_ctx, auth)
    assert cli.main(["close-account", "--email", email, "--reason", "sample"]) == 2
    out = json.loads(capsys.readouterr().out)
    assert out["changed"] is False and out["blockers"]
