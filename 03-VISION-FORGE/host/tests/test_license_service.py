"""BT-04.01.02 licensing through the engine host, against the real License Server app (synthetic data)."""
from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

import pytest
from bt_license_server.models import License, User
from bt_license_server.services import licensing
from sqlalchemy import select

from bt_forge_host.config import HostConfig
from bt_forge_host.license_service import (
    NETWORK_UNAVAILABLE,
    NOT_CONFIGURED,
    STORE_DAMAGED,
    WORKFLOW_LIMIT,
    LicenseService,
)
from bt_forge_host.rpc import INVALID_PARAMS, RpcError

from .conftest import PASSWORD, Down, Offline, travel

TWO_AI = [{"kind": "input"}, {"kind": "detect"}, {"kind": "classify"}, {"kind": "output"}]
THREE_AI = [*TWO_AI, {"kind": "segment"}]


def err(excinfo: pytest.ExceptionInfo[RpcError]) -> str:
    return (excinfo.value.data or {}).get("code", excinfo.value.code)


@pytest.fixture
def lite(accounts, computer):
    """A signed-in user on one computer with an activated Lite trial."""
    pc = computer()
    svc = pc.service()
    svc.sign_in({"email": accounts.register(), "password": PASSWORD})
    st = svc.start_trial({"label": "Sample PC"})
    return pc, svc, st


def extend_trial(ctx, svc, days: int) -> None:
    """Lengthen the Lite trial the way bt_admin does (owner 2026-12-14, F-1: over 30 days needs a reason), then
    refresh online so the computer holds a lease for the new end date.

    The Lite trial is 7 days (catalog trial_days), shorter than the 30 day refresh and the 14 day offline grace, so
    the lease tests need a longer licence to test the lease rather than the trial end.
    """
    with ctx.db.session() as s:
        actor = s.execute(select(User)).scalars().first()
        for lic in s.execute(select(License).where(License.term == "trial")).scalars():
            licensing.admin_update(ctx, s, actor=actor, roles={"bt_admin"}, license_id=lic.id,
                                   changes={"trial_days": days, "reason": "test: lease behaviour over 45 days"},
                                   ip=None)
    svc.client.refresh()  # online now; the host's refresh would wait until one is due
    st = svc.status({})
    assert st["state"] == "active"
    ends = datetime.fromisoformat(st["license_expires_at"])
    assert ends - ctx.now() > timedelta(days=days - 1)


# ------------------------------------------------------------------ first start, sign in, activation


def test_new_computer_is_not_activated(computer):
    st = computer().service().status({})
    assert st["configured"] and st["state"] == "not_activated" and not st["usable"]
    assert st["features"] == {} and st["limits"] == {}


def test_wrong_password_is_reported_with_server_code(accounts, computer):
    svc = computer().service()
    with pytest.raises(RpcError) as e:
        svc.sign_in({"email": accounts.register(), "password": "not-the-password"})
    assert err(e) == "BT-LIC-1402"
    assert svc.status({})["signed_in"] is False


def test_unverified_email_cannot_sign_in(accounts, computer):
    with pytest.raises(RpcError) as e:
        computer().service().sign_in({"email": accounts.register(verify=False), "password": PASSWORD})
    assert err(e) == "BT-LIC-1403"


@pytest.mark.parametrize("params", [
    {}, {"email": "x", "password": "p"}, {"email": "a@b.c", "password": ""}, {"email": 5, "password": "p"},
    {"email": "a@b.c", "password": "p" * 1025},
])
def test_sign_in_input_is_validated_before_any_request(computer, params):
    pc = computer()
    with pytest.raises(RpcError) as e:
        pc.service().sign_in(params)
    assert e.value.code == INVALID_PARAMS
    assert pc.recorder.requests == []


def test_trial_activation_gives_lite_entitlements(lite):
    _pc, _svc, st = lite
    assert st["state"] == "active" and st["usable"] and not st["read_only"]
    assert st["edition"] == "lite"  # display only
    assert st["features"]["forge.workflow.enabled"] is True
    assert st["features"]["forge.export.tensorrt"] is False
    assert st["limits"]["forge.workflow.max_ai_nodes"] == 2


def test_trial_counts_from_first_activation_not_from_request(accounts, computer, ctx):
    pc = computer()
    svc = pc.service()
    email = accounts.register()
    svc.sign_in({"email": email, "password": PASSWORD})
    lic = svc.client.start_trial()  # requested today ...
    travel(ctx, 10)  # ... activated ten days later, after a 7 day trial would have ended if counted from the request
    svc.sign_in({"email": email, "password": PASSWORD})
    st = svc.activate({"license_id": lic["license_id"]})
    ends = datetime.fromisoformat(st["license_expires_at"])
    assert ctx.catalog.trial_days() < 10  # the check below would not tell the two starting points apart otherwise
    assert abs(ends - (ctx.now() + timedelta(days=ctx.catalog.trial_days()))) < timedelta(minutes=5)
    assert st["state"] == "active" and st["usable"]


def test_licences_list_shows_only_vision_forge_and_activation_of_listed_licence(accounts, computer):
    pc = computer()
    svc = pc.service()
    svc.sign_in({"email": accounts.register(), "password": PASSWORD})
    lic = svc.client.start_trial()
    rows = svc.licenses({})["licenses"]
    assert [r["license_id"] for r in rows] == [lic["license_id"]]
    assert set(rows[0]) == {"license_id", "product", "edition", "term", "status", "seats", "seats_used",
                            "starts_at", "expires_at", "organization"}
    assert svc.activate({"license_id": lic["license_id"], "label": "  Bench PC  "})["usable"]


@pytest.mark.parametrize("license_id", [None, "", "abc", "../../etc", 123])
def test_activate_rejects_malformed_licence_id(lite, license_id):
    _pc, svc, _ = lite
    with pytest.raises(RpcError) as e:
        svc.activate({"license_id": license_id})
    assert e.value.code == INVALID_PARAMS


def test_activation_needs_sign_in(computer):
    with pytest.raises(RpcError) as e:
        computer().service().start_trial({})
    assert err(e) == "BT-LIC-1401"


def test_second_trial_for_same_organisation_is_refused(lite):
    _pc, svc, _ = lite
    with pytest.raises(RpcError) as e:
        svc.start_trial({})
    assert err(e).startswith("BT-LIC-44")


def test_sign_out_forgets_token_but_keeps_activation(lite):
    _pc, svc, _ = lite
    assert svc.sign_out({}) == {"signed_in": False}
    st = svc.status({})
    assert st["usable"] and st["signed_in"] is False
    with pytest.raises(RpcError) as e:
        svc.licenses({})
    assert err(e) == "BT-LIC-1401"


# ------------------------------------------------------------------ workflow node limit (Lite = 2 AI nodes)


def test_lite_allows_two_ai_nodes_not_counting_input_output(lite):
    _pc, svc, _ = lite
    assert svc.check_workflow({"nodes": TWO_AI}) == {"ok": True, "used": 2, "allowed": 2}


def test_lite_rejects_third_ai_node(lite):
    _pc, svc, _ = lite
    with pytest.raises(RpcError) as e:
        svc.check_workflow({"nodes": THREE_AI})
    assert err(e) == WORKFLOW_LIMIT
    assert e.value.data["used"] == 3 and e.value.data["allowed"] == 2


@pytest.mark.parametrize("nodes", [None, "x", [1], [{"kind": 3}], [{"kind": "detect"}] * 1001])
def test_workflow_input_is_validated(lite, nodes):
    _pc, svc, _ = lite
    with pytest.raises(RpcError) as e:
        svc.check_workflow({"nodes": nodes})
    assert e.value.code == INVALID_PARAMS


def test_workflow_refused_when_not_activated(computer):
    with pytest.raises(RpcError) as e:
        computer().service().check_workflow({"nodes": TWO_AI})
    assert err(e) == WORKFLOW_LIMIT and e.value.data["allowed"] == 0


# ------------------------------------------------------------------ network loss / server down


def test_network_lost_keeps_working_on_current_lease(lite, ctx):
    pc, svc, _ = lite
    extend_trial(ctx, svc, 90)
    pc.network = Offline()
    travel(ctx, 31)  # refresh is due, the computer is offline
    st = svc.refresh({})
    assert st["state"] == "grace" and st["usable"]
    assert st["limits"]["forge.workflow.max_ai_nodes"] == 2


def test_server_unavailable_is_not_a_licence_failure(lite, ctx):
    pc, svc, _ = lite
    extend_trial(ctx, svc, 90)
    pc.network = Down()
    travel(ctx, 31)
    st = svc.refresh({})
    assert st["state"] == "grace" and st["usable"]


def test_sign_in_while_offline_reports_network_code(accounts, computer):
    pc = computer()
    pc.network = Offline()
    with pytest.raises(RpcError) as e:
        pc.service().sign_in({"email": "someone@example.com", "password": PASSWORD})
    assert err(e) == NETWORK_UNAVAILABLE


def test_deactivate_while_offline_changes_nothing(lite):
    pc, svc, _ = lite
    pc.network = Offline()
    with pytest.raises(RpcError) as e:
        svc.deactivate({})
    assert err(e) == NETWORK_UNAVAILABLE
    assert svc.status({})["usable"]


def test_offline_lease_end_blocks_features_then_refresh_recovers(lite, ctx):
    pc, svc, _ = lite
    extend_trial(ctx, svc, 90)
    pc.network = Offline()
    travel(ctx, 45)  # past the 30 day refresh and the 14 day offline grace
    st = svc.refresh({})
    assert st["state"] == "expired" and st["read_only"] and not st["usable"]
    assert not any(st["features"].values()) and st["limits"]["forge.workflow.max_ai_nodes"] == 0
    pc.network = pc.recorder
    assert svc.refresh({})["state"] == "active"


# ------------------------------------------------------------------ expiry, revocation, tampering, clock, device


def test_trial_end_is_expired_and_read_only(lite, ctx):
    _pc, svc, _ = lite
    travel(ctx, ctx.catalog.trial_days() + 1)
    st = svc.refresh({})
    assert st["state"] == "expired" and st["read_only"]
    with pytest.raises(RpcError) as e:
        svc.check_workflow({"nodes": TWO_AI})
    assert err(e) == WORKFLOW_LIMIT


def test_revocation_reaches_computer_at_next_refresh(lite, ctx):
    _pc, svc, _ = lite
    with ctx.db.session() as s:
        for lic in s.execute(select(License)).scalars():
            lic.status = "revoked"
    assert svc.status({})["usable"]  # offline check cannot know yet (documented limitation)
    travel(ctx, 31)
    st = svc.refresh({})
    assert st["state"] == "revoked" and not st["usable"]


def test_check_now_shows_a_staff_change_at_once(lite, ctx):
    """ "Check License now" (force=true) asks the server even when no refresh is due."""
    _pc, svc, _ = lite
    before = svc.status({})["license_expires_at"]
    with ctx.db.session() as s:
        for lic in s.execute(select(License)).scalars():
            lic.status = "revoked"
    assert svc.refresh({})["state"] == "active"  # scheduled check: not due, stays offline
    with pytest.raises(RpcError) as e:
        svc.refresh({"force": True})
    assert err(e) == "BT-LIC-4405"
    st = svc.status({})
    assert st["state"] == "revoked" and not st["usable"] and st["license_expires_at"] == before


def test_check_now_picks_up_a_trial_extended_by_staff(lite, ctx):
    _pc, svc, _ = lite
    before = datetime.fromisoformat(svc.status({})["license_expires_at"])
    with ctx.db.session() as s:
        actor = s.execute(select(User)).scalars().first()
        for lic in s.execute(select(License).where(License.term == "trial")).scalars():
            licensing.admin_update(ctx, s, actor=actor, roles={"bt_admin"}, license_id=lic.id,
                                   changes={"trial_days": 30}, ip=None)
    assert datetime.fromisoformat(svc.refresh({})["license_expires_at"]) == before  # not due yet
    st = svc.refresh({"force": True})
    assert st["state"] == "active"
    assert datetime.fromisoformat(st["license_expires_at"]) - before == timedelta(days=30 - ctx.catalog.trial_days())


def test_check_now_offline_keeps_working(lite):
    pc, svc, _ = lite
    pc.network = Offline()
    with pytest.raises(RpcError) as e:
        svc.refresh({"force": True})
    assert err(e) == NETWORK_UNAVAILABLE
    assert svc.status({})["usable"]


def test_check_now_rejects_a_bad_force_value(lite):
    _pc, svc, _ = lite
    with pytest.raises(RpcError) as e:
        svc.refresh({"force": "yes"})
    assert e.value.code == INVALID_PARAMS


def test_tampered_lease_is_invalid(lite):
    pc, svc, _ = lite
    data = pc.store.load()
    data["lease"]["entitlements"]["forge.workflow.max_ai_nodes"] = -1
    pc.store.save(data)
    st = svc.status({})
    assert st["state"] == "invalid" and not st["usable"]
    assert st["features"] == {} and st["limits"] == {}  # the UI treats a missing key as not allowed


def test_damaged_store_is_reported(lite, monkeypatch):
    pc, svc, _ = lite
    from bt_license_client import StoreError

    def broken():
        raise StoreError("licence store is damaged; activate again")

    monkeypatch.setattr(pc.store, "load", broken)
    st = svc.status({})  # SDK status() turns a damaged store into INVALID
    assert st["state"] == "invalid"
    with pytest.raises(RpcError) as e:
        svc.deactivate({})
    assert err(e) == STORE_DAMAGED


def test_clock_rollback_is_detected_offline(lite):
    pc, svc, _ = lite
    pc.network = Offline()
    pc.clock_offset = -timedelta(days=3)
    st = svc.refresh({})
    assert st["state"] == "clock_suspect" and not st["usable"]


def test_hardware_change_needs_server_confirmation(lite):
    pc, svc, _ = lite
    pc.components["mac"] = "changed"
    pc.network = Offline()
    assert svc.refresh({})["state"] == "device_changed"
    pc.network = pc.recorder
    assert svc.refresh({})["usable"]


def test_device_transfer_frees_the_seat_for_another_computer(accounts, computer):
    email = accounts.register()
    first = computer().service()
    first.sign_in({"email": email, "password": PASSWORD})
    st = first.start_trial({})
    assert st["usable"]
    assert first.deactivate({})["state"] == "not_activated"
    second = computer().service()
    lic = second.sign_in({"email": email, "password": PASSWORD})["licenses"][0]
    assert second.activate({"license_id": lic["license_id"]})["usable"]


# ------------------------------------------------------------------ build without pinned key


def test_build_without_pinned_key_reports_not_configured():
    svc = LicenseService(HostConfig("production", "https://www.biotensor.tech/api/license", {}), None)
    st = svc.status({})
    assert st["configured"] is False and not st["usable"]
    assert svc.refresh({})["configured"] is False
    for method, params in ((svc.sign_in, {"email": "a@example.com", "password": "x"}), (svc.start_trial, {}),
                           (svc.check_workflow, {"nodes": TWO_AI})):
        with pytest.raises(RpcError) as e:
            method(params)
        assert err(e) == NOT_CONFIGURED


# ------------------------------------------------------------------ privacy: what is sent to the server


def test_only_licence_endpoints_are_called_and_no_project_data_is_sent(lite, ctx):
    pc, svc, _ = lite
    svc.check_workflow({"nodes": [*TWO_AI[:2], {"kind": "output", "dataset": "C:/customer/images"}]})
    travel(ctx, 31)
    svc.refresh({})
    svc.deactivate({})
    paths = {p for _m, p, _b in pc.recorder.requests}
    allowed_prefixes = ("/v1/auth/token", "/v1/trials", "/v1/me/licenses", "/v1/activations", "/v1/keys")
    assert paths and all(p.startswith(allowed_prefixes) for p in paths), paths
    sent = b"".join(b for _m, _p, b in pc.recorder.requests)
    assert b"customer" not in sent and b"dataset" not in sent
    for _m, p, body in pc.recorder.requests:
        if p == "/v1/activations":
            doc = json.loads(body)
            assert set(doc) == {"license_id", "device", "app"}
            assert set(doc["device"]) <= {"fingerprint", "public_key", "components", "label"}


def test_status_dto_is_json_serialisable_and_has_no_secrets(lite):
    _pc, _svc, st = lite
    text = json.dumps(st)
    assert "device_key" not in text and "PRIVATE" not in text and "signature" not in text
    assert "access_token" not in text
    assert datetime.fromisoformat(st["expires_at"]).tzinfo is not None
    assert datetime.fromisoformat(st["expires_at"]) > datetime.now(UTC) - timedelta(days=1)


def test_b18_unreadable_licence_file_is_explained_and_reactivation_replaces_it(accounts, computer, ctx, tmp_path):
    """B-18: a damaged license.dat no longer blocks activation (it did: activation read the file first)."""
    import uuid

    from bt_license_client import SecureStore

    pc = computer()
    pc.store = SecureStore(tmp_path / "license.dat", use_dpapi=False)
    svc = pc.service()
    email = accounts.register()
    svc.sign_in({"email": email, "password": PASSWORD})
    st = svc.start_trial({"label": "Sample PC"})
    lic_id = svc.licenses({})["licenses"][0]["license_id"]
    activation = pc.store.load()["lease"]["activation_id"]
    good = (tmp_path / "license.dat").read_bytes()
    (tmp_path / "license.dat").write_bytes(good[: len(good) // 3])  # cut short (e.g. power lost while copying)
    damaged = (tmp_path / "license.dat").read_bytes()
    st = svc.status({})
    assert st["state"] == "invalid" and not st["usable"] and st["reason"].startswith("store_unreadable")
    # no free seat (this computer's old key is gone): refused by the server, the file stays as it was
    with pytest.raises(RpcError) as e:
        svc.activate({"license_id": lic_id})
    assert err(e) == "BT-LIC-4409" and (tmp_path / "license.dat").read_bytes() == damaged
    # the organisation's administrator / support resets this computer's seat, then activation replaces the file
    with ctx.db.session() as s:
        actor = s.execute(select(User)).scalars().first()
        licensing.admin_reset(ctx, s, actor=actor, activation_id=uuid.UUID(activation), ip=None)
    st = svc.activate({"license_id": lic_id, "label": "Sample PC"})
    assert st["state"] == "active" and st["usable"] and st["features"]["forge.task.classification"]
    assert (tmp_path / "license.dat.damaged.json").exists()
    assert "PRIVATE KEY" not in (tmp_path / "license.dat.damaged.json").read_text(encoding="utf-8")
