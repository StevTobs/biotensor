"""Client SDK against the real server app: scenarios 1, 4–6, 9–17 from the desktop side."""
from __future__ import annotations

import hashlib
import json
import secrets
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select

from bt_license_client import (
    RUNTIME_FREE_ENTITLEMENTS,
    LicenseClient,
    LicenseError,
    MemoryStore,
    NetworkError,
    SecureStore,
    State,
    WorkflowLimitError,
    count_ai_nodes,
)
from bt_license_client import crypto as client_crypto
from bt_license_server import keys as server_keys
from bt_license_server.models import SigningKey
from bt_license_server.signing import canonical_json as server_canonical

from ..conftest import PASSWORD


def components() -> dict[str, str]:
    return {n: hashlib.sha256(secrets.token_bytes(8)).hexdigest() for n in ("machine", "cpu", "mac", "os")}


class DeviceClock:
    """The computer's clock: follows server time plus a user-controlled offset."""

    def __init__(self, ctx):
        self.ctx, self.offset = ctx, timedelta(0)

    def __call__(self):
        return self.ctx.now() + self.offset


@pytest.fixture
def pinned(ctx):
    with ctx.db.session() as s:
        k = server_keys.active_key(s)
        return {k.key_id: k.public_key}


def make_client(api, pinned, product="vision-forge", store=None, comps=None, http=None, clock=None):
    return LicenseClient(base_url="http://testserver", product=product, app_version="0.1.0",
                         store=store or MemoryStore(), pinned_keys=pinned, http=http or api.c,
                         clock=clock or DeviceClock(api.ctx), components=comps or components(), os_name="Test OS")


def forge_trial(api, pinned, trial_days=90, **kw):
    """Lease-mechanics tests (offline, grace, refresh) need a trial longer than one 30 + 14 day lease cycle,
    so they use a 90-day trial set by staff; the default 7-day trial is tested in test_trial_length.py."""
    email = api.register()
    client = make_client(api, pinned, **kw)
    client.sign_in(email, PASSWORD)
    lic = client.start_trial()
    if trial_days:
        api.set_trial_days(lic["license_id"], trial_days)
    st = client.activate(lic["license_id"], label="Sample PC")
    return client, st, lic, email


class Offline(httpx.BaseTransport):
    def handle_request(self, request):
        raise httpx.ConnectError("network is down (simulated)")


class Down(httpx.BaseTransport):
    def handle_request(self, request):
        return httpx.Response(503, json={"code": "BT-LIC-5503", "title": "unavailable"})


# ------------------------------------------------------------------ contract between SDK and server


def test_canonical_json_is_identical_on_both_sides():
    doc = {"b": 1, "a": {"z": True, "y": None, "x": [3, "ไทย", "é"]}, "n": -1}
    assert client_crypto.canonical_json(doc) == server_canonical(doc)
    with pytest.raises(ValueError):
        client_crypto.canonical_json({"f": 1.5})


def test_runtime_free_set_matches_server_catalog(api):
    server = api.c.get("/v1/catalog").json()["products"]["vision-runtime"]["runtime-free"]["entitlements"]
    assert server == RUNTIME_FREE_ENTITLEMENTS


def test_ai_node_counting_excludes_input_and_output():
    nodes = [{"kind": "input"}, {"kind": "detect"}, {"kind": "classify"}, {"kind": "Output"}]
    assert count_ai_nodes(nodes) == 2


# ------------------------------------------------------------------ scenario 1 / 16: valid lease, Lite node limit


def test_scenario_1_activation_gives_usable_status(api, pinned):
    _client, st, _, _ = forge_trial(api, pinned)
    assert st.state == State.ACTIVE and st.edition == "lite"
    assert st.has("forge.workflow.enabled") and st.limit("forge.workflow.max_ai_nodes") == 2
    assert not st.has("forge.export.tensorrt")


def test_scenario_16_lite_rejects_third_ai_node(api, pinned):
    client, _st, _, _ = forge_trial(api, pinned)
    two = [{"kind": "input"}, {"kind": "detect"}, {"kind": "classify"}, {"kind": "output"}]
    client.check_workflow(two)
    with pytest.raises(WorkflowLimitError) as e:
        client.check_workflow([*two, {"kind": "segment"}])
    assert e.value.used == 3 and e.value.allowed == 2


# ------------------------------------------------------------------ scenarios 5 / 6: tampering


def test_scenario_5_tampered_lease_in_store_is_invalid(api, pinned):
    store = MemoryStore()
    client, *_ = forge_trial(api, pinned, store=store)
    data = store.load()
    data["lease"]["entitlements"]["forge.workflow.max_ai_nodes"] = -1
    store.save(data)
    st = client.status()
    assert st.state == State.INVALID and not st.has("forge.workflow.enabled")


def test_scenario_6_lease_signed_by_unknown_key_is_invalid(api, pinned):
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    store = MemoryStore()
    client, *_ = forge_trial(api, pinned, store=store)
    data = store.load()
    lease = data["lease"]
    forged = {k: v for k, v in lease.items() if k != "signature"}
    forged["entitlements"]["forge.export.tensorrt"] = True
    attacker = Ed25519PrivateKey.generate()
    forged["signature"] = client_crypto.b64u(attacker.sign(client_crypto.canonical_json(forged)))
    data["lease"] = forged
    # attacker also adds their key to the cached key list, without a valid endorsement
    data["published_keys"] = [{"key_id": "evil-key", "public_key": client_crypto.public_key_b64(attacker),
                               "created_at": "2026-01-01T00:00:00Z", "endorsed_by": lease["key_id"],
                               "endorsement": "A" * 86}]
    forged["key_id"] = "evil-key"
    store.save(data)
    assert client.status().state == State.INVALID


def test_lease_copied_to_another_computer_is_invalid(api, pinned):
    store = MemoryStore()
    forge_trial(api, pinned, store=store)
    stolen = store.load()["lease"]
    other_store = MemoryStore()
    other = make_client(api, pinned, store=other_store)
    other_store.update(lease=stolen)  # other computer has its own device key
    st = other.status()
    assert st.state == State.INVALID and "another computer" in st.reason


def test_device_changed_until_server_confirms(api, pinned):
    comps = components()
    client, *_ = forge_trial(api, pinned, comps=comps)
    client._components = dict(comps, mac="0" * 64)  # one part replaced
    assert client.status().state == State.DEVICE_CHANGED
    assert client.ensure_fresh().state == State.ACTIVE


# ------------------------------------------------------------------ scenarios 10 / 11 / 12: offline


def test_scenario_10_offline_keeps_working_until_lease_expires(api, pinned):
    store = MemoryStore()
    clock = DeviceClock(api.ctx)
    client, *_ = forge_trial(api, pinned, store=store, clock=clock)
    offline = make_client(api, pinned, store=store, http=httpx.Client(transport=Offline(), base_url="http://x"),
                          clock=clock, comps=client.components)
    api.travel(20)
    assert offline.ensure_fresh().state == State.ACTIVE
    api.travel(15)  # day 35: refresh due, still inside the 14-day grace
    st = offline.ensure_fresh()
    assert st.state == State.GRACE and st.has("forge.workflow.enabled")
    with pytest.raises(NetworkError):
        offline.refresh()


def test_scenario_11_server_unavailable_is_not_a_licence_failure(api, pinned):
    store = MemoryStore()
    clock = DeviceClock(api.ctx)
    client, *_ = forge_trial(api, pinned, store=store, clock=clock)
    down = make_client(api, pinned, store=store, http=httpx.Client(transport=Down(), base_url="http://x"),
                       clock=clock, comps=client.components)
    api.travel(31)
    with pytest.raises(NetworkError):
        down.refresh()
    assert down.status().state == State.GRACE


def test_scenario_12_offline_lease_expiry_blocks_features_then_refresh_recovers(api, pinned):
    store = MemoryStore()
    clock = DeviceClock(api.ctx)
    client, *_ = forge_trial(api, pinned, store=store, clock=clock)
    offline = make_client(api, pinned, store=store, http=httpx.Client(transport=Offline(), base_url="http://x"),
                          clock=clock, comps=client.components)
    api.travel(45)  # 30 days + 14 grace passed without connecting
    st = offline.ensure_fresh()
    assert st.state == State.EXPIRED and st.read_only and not st.has("forge.workflow.enabled")
    assert st.reason.startswith("lease expired")
    st = client.ensure_fresh()  # back online, trial still has 45 days
    assert st.state == State.ACTIVE


def test_monthly_refresh_extends_lease(api, pinned):
    client, st, _, _ = forge_trial(api, pinned)
    first_refresh_after = st.refresh_after
    api.travel(31)
    st = client.ensure_fresh()
    assert st.state == State.ACTIVE and st.refresh_after > first_refresh_after


# ------------------------------------------------------------------ scenario 13: clock rollback


def test_scenario_13_clock_rollback_detected_offline(api, pinned):
    clock = DeviceClock(api.ctx)
    client, *_ = forge_trial(api, pinned, clock=clock)
    api.travel(40)  # in grace; user turns the clock back to look "fresh"
    assert client.status().state == State.GRACE
    clock.offset = -timedelta(days=30)
    st = client.status()
    assert st.state == State.CLOCK_SUSPECT and not st.has("forge.workflow.enabled")
    clock.offset = timedelta(0)  # clock corrected
    assert client.status().state == State.GRACE


def test_small_clock_drift_is_tolerated(api, pinned):
    clock = DeviceClock(api.ctx)
    client, *_ = forge_trial(api, pinned, clock=clock)
    clock.offset = -timedelta(hours=3)
    assert client.status().state == State.ACTIVE


# ------------------------------------------------------------------ scenarios 3 / 4 / 14: server decisions


def test_scenario_3_trial_end_is_expired_and_read_only(api, pinned):
    client, *_ = forge_trial(api, pinned)
    api.travel(91)
    st = client.ensure_fresh()
    assert st.state == State.EXPIRED and st.reason == "licence ended" and st.read_only


def test_scenario_4_revocation_reaches_client_at_next_refresh(api, pinned):
    client, _, lic, _ = forge_trial(api, pinned)
    csrf = api.admin_login("bt_admin")
    api.c.patch(f"/v1/admin/licenses/{lic['license_id']}", headers=csrf, json={"status": "revoked", "reason": "sample"})
    assert client.status().state == State.ACTIVE  # offline view: not known yet (documented limitation)
    with pytest.raises(LicenseError) as e:
        client.refresh()
    assert e.value.code == "BT-LIC-4405"
    assert client.status().state == State.REVOKED


def test_check_now_shows_a_staff_change_before_the_next_refresh_is_due(api, pinned):
    """ "Check License now": a trial extended by BIOTENSOR staff shows at once, not at the next refresh."""
    client, st, lic, _ = forge_trial(api, pinned, trial_days=7)
    before = st.license_expires_at
    csrf = api.admin_login("bt_admin")
    assert api.c.patch(f"/v1/admin/licenses/{lic['license_id']}", headers=csrf, json={"trial_days": 30}).status_code == 200
    assert client.ensure_fresh().license_expires_at == before  # not due yet: the scheduled check stays offline
    st = client.check_now()
    assert st.state == State.ACTIVE and st.license_expires_at - before == timedelta(days=23)


def test_check_now_reports_a_seat_reset_by_staff(api, pinned):
    client, _, _, _ = forge_trial(api, pinned)
    activation_id = client.store.load()["lease"]["activation_id"]
    csrf = api.admin_login("bt_admin")
    assert api.c.post(f"/v1/admin/activations/{activation_id}/reset", headers=csrf).status_code == 204
    assert client.status().state == State.ACTIVE  # offline view: not known yet
    with pytest.raises(LicenseError) as e:
        client.check_now()
    assert e.value.code == "BT-LIC-4412"
    assert not client.status().state.usable


def test_check_now_offline_keeps_the_lease(api, pinned):
    client, *_ = forge_trial(api, pinned)
    client.http = httpx.Client(transport=httpx.MockTransport(lambda r: (_ for _ in ()).throw(httpx.ConnectError("down"))),
                               base_url="http://offline.invalid")
    with pytest.raises(NetworkError):
        client.check_now()
    assert client.status().state == State.ACTIVE


def test_scenario_14_validation_failure_codes_are_exposed(api, pinned):
    email = api.register()
    client = make_client(api, pinned)
    with pytest.raises(LicenseError) as e:
        client.sign_in(email, "wrong-password-0")
    assert e.value.code == "BT-LIC-1402"
    client.sign_in(email, PASSWORD)
    with pytest.raises(LicenseError) as e:
        client.activate("00000000-0000-4000-8000-000000000000")
    assert e.value.code == "BT-LIC-0404"
    with pytest.raises(LicenseError):
        client.refresh()  # not activated


# ------------------------------------------------------------------ scenario 9: transfer


def test_scenario_9_transfer_between_computers(api, pinned):
    old, _, lic, email = forge_trial(api, pinned)
    new = make_client(api, pinned)
    new.sign_in(email, PASSWORD)
    with pytest.raises(LicenseError) as e:
        new.activate(lic["license_id"])
    assert e.value.code == "BT-LIC-4409"
    old.deactivate()
    assert old.status().state == State.NOT_ACTIVATED
    assert new.activate(lic["license_id"]).state == State.ACTIVE


# ------------------------------------------------------------------ scenario 17: Runtime Free independent of Forge


def test_scenario_17_forge_expired_runtime_free_still_works(api, pinned):
    forge, *_ = forge_trial(api, pinned)
    runtime = make_client(api, pinned, product="vision-runtime")
    api.travel(120)
    assert forge.ensure_fresh().state == State.EXPIRED
    ents = runtime.runtime_entitlements()  # no account, no activation, no network
    assert ents["runtime.inference.single_model"] is True
    assert ents["runtime.automation.enabled"] is False


def test_runtime_pro_adds_automation(api, pinned):
    import uuid

    email = api.register()
    auth = api.login(email)
    csrf = api.admin_login("bt_admin")
    lic = api.c.post("/v1/admin/licenses", headers={**csrf, "Idempotency-Key": str(uuid.uuid4())}, json={
        "organization_id": api.org_id(auth), "product": "vision-runtime", "edition": "runtime-pro", "seats": 1,
        "term": "annual"}).json()
    runtime = make_client(api, pinned, product="vision-runtime")
    runtime.sign_in(email, PASSWORD)
    runtime.activate(lic["license_id"])
    assert runtime.runtime_entitlements()["runtime.automation.enabled"] is True


# ------------------------------------------------------------------ key rotation (BT-03.01.30)


def test_rotated_key_is_trusted_through_endorsement(api, pinned, ctx):
    client, *_ = forge_trial(api, pinned)
    with ctx.db.session() as s:
        old, new = server_keys.rotate_lease_key(ctx, s)
    api.travel(31)
    st = client.ensure_fresh()  # new lease signed by the new key; client pinned only the old one
    assert st.state == State.ACTIVE
    assert client.store.load()["lease"]["key_id"] == new.key_id
    with ctx.db.session() as s:
        statuses = {k.key_id: k.status for k in s.execute(select(SigningKey)).scalars()}
    assert statuses == {old.key_id: "retiring", new.key_id: "active"}


# ------------------------------------------------------------------ storage


def test_file_store_roundtrip_and_damage(tmp_path):
    store = SecureStore(tmp_path / "lic.json")
    store.update(a=1)
    assert store.load() == {"a": 1}
    (tmp_path / "lic.json").write_bytes(b"\x00garbage")
    from bt_license_client import StoreError

    with pytest.raises(StoreError):
        store.load()


def test_damaged_store_gives_invalid_status_not_crash(api, pinned, tmp_path):
    store = SecureStore(tmp_path / "lic.json")
    client, *_ = forge_trial(api, pinned, store=store)
    (tmp_path / "lic.json").write_bytes(b"not json")
    assert client.status().state == State.INVALID


def test_store_does_not_contain_tokens_or_password(api, pinned, tmp_path):
    store = SecureStore(tmp_path / "lic.json", use_dpapi=False)
    client, *_ = forge_trial(api, pinned, store=store)
    raw = (tmp_path / "lic.json").read_text()
    assert PASSWORD not in raw and "access_token" not in raw and client._access_token not in raw
    assert json.loads(raw)["lease"]["signature"]


@pytest.mark.skipif(__import__("sys").platform != "win32", reason="DPAPI is Windows only")
def test_dpapi_store_is_encrypted_at_rest(api, pinned, tmp_path):
    store = SecureStore(tmp_path / "lic.bin")
    forge_trial(api, pinned, store=store)
    raw = (tmp_path / "lic.bin").read_bytes()
    assert b"PRIVATE KEY" not in raw and b"signature" not in raw
    assert store.load()["device_key"].startswith("-----BEGIN PRIVATE KEY-----")


def test_random_mac_fallback_does_not_change_the_fingerprint(monkeypatch):
    """Machines without a readable MAC: uuid.getnode() is random per process (multicast bit set)."""
    import random
    import uuid as uuid_mod

    from bt_license_client import fingerprint as fp

    monkeypatch.setattr(uuid_mod, "getnode", lambda: random.getrandbits(48) | (1 << 40))
    assert fp.fingerprint(fp.collect_components()) == fp.fingerprint(fp.collect_components())
    monkeypatch.setattr(uuid_mod, "getnode", lambda: 0x001122334455)  # a real (unicast) MAC is still used
    assert fp.collect_components()["mac"] == fp._hash("001122334455")
