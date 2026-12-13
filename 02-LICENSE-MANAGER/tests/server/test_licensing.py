"""Licence lifecycle through the HTTP API: mandatory scenarios 1–9, 12–15, 17 (server side)."""
from __future__ import annotations

import json
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from bt_license_server.signing import b64u_decode, canonical_json

from ..conftest import Device


def verify_lease(api, lease: dict) -> bool:
    keys = {k["key_id"]: k["public_key"] for k in api.c.get("/v1/keys").json()["keys"]}
    body = {k: v for k, v in lease.items() if k != "signature"}
    try:
        Ed25519PublicKey.from_public_bytes(b64u_decode(keys[lease["key_id"]])).verify(
            b64u_decode(lease["signature"]), canonical_json(body))
        return True
    except Exception:  # noqa: BLE001
        return False


def iso(dt: datetime) -> datetime:
    return datetime.fromisoformat(dt.replace("Z", "+00:00"))


# ------------------------------------------------------------------ trial (BT-03.01.15–16)


def test_trial_starts_at_first_activation_and_lasts_7_days(api):
    email, auth = api.user()
    lic = api.trial(auth)
    assert lic["edition"] == "lite" and lic["status"] == "not_started" and lic["starts_at"] is None
    api.travel(10)  # installing late does not cost trial days (D-02 proposal)
    auth = api.login(email)
    lease = api.activate(auth, lic["license_id"], Device()).json()["lease"]
    started = api.c.get("/v1/me/licenses", headers=auth).json()[0]
    assert iso(started["starts_at"]) == iso(lease["issued_at"])
    assert iso(started["expires_at"]) - iso(started["starts_at"]) == timedelta(days=7)


def test_scenario_1_valid_license_gives_signed_lease(api):
    _, auth = api.user()
    lic = api.trial(auth)
    r = api.activate(auth, lic["license_id"], Device())
    assert r.status_code == 201, r.text
    lease = r.json()["lease"]
    assert verify_lease(api, lease)
    assert lease["entitlements"]["forge.workflow.max_ai_nodes"] == 2
    assert iso(lease["license_expires_at"]) - iso(lease["issued_at"]) == timedelta(days=7)
    assert iso(lease["refresh_after"]) - iso(lease["issued_at"]) == timedelta(days=7)  # never past the licence end
    lics = api.c.get("/v1/me/licenses", headers=auth).json()
    assert lics[0]["status"] == "active" and lics[0]["seats_used"] == 1


def test_trial_only_once_per_organization(api):
    _, auth = api.user()
    api.trial(auth)
    r = api.c.post("/v1/trials", headers=auth)
    assert r.status_code == 409 and r.json()["code"] == "BT-LIC-4403"


def test_trial_not_reusable_on_same_computer_with_new_account(api):
    pc = Device()
    _, a1 = api.user()
    assert api.activate(a1, api.trial(a1)["license_id"], pc).status_code == 201
    _, a2 = api.user()
    r = api.activate(a2, api.trial(a2)["license_id"], pc)
    assert r.status_code == 409 and r.json()["code"] == "BT-LIC-4403"


def test_unverified_cannot_start_trial(api):
    email = api.register(verify=False)
    # cannot even sign in; trial requires a session
    assert api.c.post("/v1/trials").status_code == 401
    assert email


# ------------------------------------------------------------------ scenario 2: invalid licence


def test_scenario_2_unknown_or_foreign_license_is_not_found(api):
    _, owner = api.user()
    lic = api.trial(owner)
    _, other = api.user()
    r1 = api.activate(other, lic["license_id"], Device())
    r2 = api.activate(other, str(uuid.uuid4()), Device())
    assert r1.status_code == r2.status_code == 404  # no IDOR oracle: same answer for "exists but not yours"


def test_wrong_product_is_refused(api):
    _, auth = api.user()
    lic = api.trial(auth)
    r = api.activate(auth, lic["license_id"], Device(), product="vision-runtime")
    assert r.status_code == 402 and r.json()["code"] == "BT-LIC-4402"


# ------------------------------------------------------------------ scenario 3 / 12: expiry


def test_scenario_3_expired_trial_cannot_activate_or_refresh(api):
    email, auth = api.user()
    lic = api.trial(auth)
    pc = Device()
    lease = api.activate(auth, lic["license_id"], pc).json()["lease"]
    api.travel(91)
    auth = api.login(email)
    r = api.activate(auth, lic["license_id"], Device())
    assert r.status_code == 410 and r.json()["code"] == "BT-LIC-4410"
    r = api.refresh(lease["activation_id"], lease["lease_id"], pc)
    assert r.status_code == 410
    assert api.c.get("/v1/me/licenses", headers=auth).json()[0]["status"] == "expired"


def test_scenario_12_lease_never_outlives_license(api):
    _, auth = api.user()
    lic = api.trial(auth)
    pc = Device()
    lease = api.activate(auth, lic["license_id"], pc).json()["lease"]
    api.travel(3)  # 4 days left on the 7-day trial
    r = api.refresh(lease["activation_id"], lease["lease_id"], pc)
    assert r.status_code == 200, r.text
    new = r.json()["lease"]
    assert new["expires_at"] == new["license_expires_at"] == lease["license_expires_at"]
    assert new["refresh_after"] <= new["expires_at"]


# ------------------------------------------------------------------ scenario 4: revocation


def test_scenario_4_revoked_license_stops_refresh(api):
    _, auth = api.user()
    lic = api.trial(auth)
    pc = Device()
    lease = api.activate(auth, lic["license_id"], pc).json()["lease"]
    csrf = api.admin_login("bt_admin")
    r = api.c.patch(f"/v1/admin/licenses/{lic['license_id']}", headers=csrf,
                    json={"status": "revoked", "reason": "test: chargeback (sample)"})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "revoked"
    r = api.refresh(lease["activation_id"], lease["lease_id"], pc)
    assert r.status_code == 403 and r.json()["code"] == "BT-LIC-4405"


def test_suspend_and_reinstate(api):
    _, auth = api.user()
    lic = api.trial(auth)
    pc = Device()
    lease = api.activate(auth, lic["license_id"], pc).json()["lease"]
    csrf = api.admin_login("bt_admin")
    url = f"/v1/admin/licenses/{lic['license_id']}"
    assert api.c.patch(url, headers=csrf, json={"status": "suspended", "reason": "sample"}).status_code == 200
    assert api.refresh(lease["activation_id"], lease["lease_id"], pc).status_code == 403
    assert api.c.patch(url, headers=csrf, json={"status": "active"}).status_code == 200
    assert api.refresh(lease["activation_id"], lease["lease_id"], pc).status_code == 200


# ------------------------------------------------------------------ scenarios 5 / 6: tampering, bad signature


def test_scenario_5_tampered_lease_fails_verification(api):
    _, auth = api.user()
    lease = api.activate(auth, api.trial(auth)["license_id"], Device()).json()["lease"]
    assert verify_lease(api, lease)
    forged = json.loads(json.dumps(lease))
    forged["entitlements"]["forge.workflow.max_ai_nodes"] = -1
    assert not verify_lease(api, forged)
    later = dict(lease, expires_at="2099-01-01T00:00:00Z")
    assert not verify_lease(api, later)


def test_scenario_6_refresh_with_wrong_device_key_is_rejected(api):
    _, auth = api.user()
    pc = Device()
    lease = api.activate(auth, api.trial(auth)["license_id"], pc).json()["lease"]
    thief = Device(components=pc.components)  # same hardware hashes, different key
    r = api.refresh(lease["activation_id"], lease["lease_id"], thief)
    assert r.status_code == 401 and r.json()["code"] == "BT-LIC-1406"


def test_refresh_replay_is_rejected(api):
    _, auth = api.user()
    pc = Device()
    lease = api.activate(auth, api.trial(auth)["license_id"], pc).json()["lease"]
    assert api.refresh(lease["activation_id"], lease["lease_id"], pc, nonce="n" * 24).status_code == 200
    r = api.refresh(lease["activation_id"], lease["lease_id"], pc, nonce="n" * 24)
    assert r.status_code == 401 and r.json()["code"] == "BT-LIC-1407"


def test_refresh_with_stale_timestamp_is_rejected(api):
    _, auth = api.user()
    pc = Device()
    lease = api.activate(auth, api.trial(auth)["license_id"], pc).json()["lease"]
    old = int(api.ctx.now().timestamp()) - 3600
    assert api.refresh(lease["activation_id"], lease["lease_id"], pc, ts=old).status_code == 401


def test_refresh_body_swapped_after_signing_is_rejected(api):
    _, auth = api.user()
    pc = Device()
    lease = api.activate(auth, api.trial(auth)["license_id"], pc).json()["lease"]
    path = f"/v1/activations/{lease['activation_id']}/lease"
    signed_body = json.dumps({"lease_id": lease["lease_id"], "device_time": api.ctx.now().isoformat(),
                              "app_version": "1"}).encode()
    headers = pc.signed_headers("POST", path, signed_body, ts=int(api.ctx.now().timestamp()))
    other_body = signed_body.replace(b'"1"', b'"2"')
    assert api.c.post(path, content=other_body, headers=headers).status_code == 401


# ------------------------------------------------------------------ scenarios 7 / 8: seats, races


def test_scenario_7_second_device_exceeds_seat(api):
    _, auth = api.user()
    lic = api.trial(auth)
    assert api.activate(auth, lic["license_id"], Device()).status_code == 201
    r = api.activate(auth, lic["license_id"], Device())
    assert r.status_code == 409 and r.json()["code"] == "BT-LIC-4409"


def test_same_device_again_returns_current_seat(api):
    _, auth = api.user()
    lic = api.trial(auth)
    pc = Device()
    first = api.activate(auth, lic["license_id"], pc)
    again = api.activate(auth, lic["license_id"], pc)
    assert first.status_code == 201 and again.status_code == 200
    assert first.json()["lease"]["activation_id"] == again.json()["lease"]["activation_id"]


def test_idempotency_key_returns_first_result(api):
    _, auth = api.user()
    lic = api.trial(auth)
    pc = Device()
    key = str(uuid.uuid4())
    a = api.activate(auth, lic["license_id"], pc, key=key)
    b = api.activate(auth, lic["license_id"], pc, key=key)
    assert a.status_code == b.status_code == 201
    assert a.json() == b.json()
    c = api.activate(auth, lic["license_id"], Device(), key=key)  # same key, different request
    assert c.status_code == 422 and c.json()["code"] == "BT-LIC-0422"


def test_missing_idempotency_key(api):
    _, auth = api.user()
    lic = api.trial(auth)
    r = api.c.post("/v1/activations", headers=auth, json={
        "license_id": lic["license_id"], "device": Device().as_json(),
        "app": {"product": "vision-forge", "version": "1", "os": "x"}})
    assert r.status_code == 400


def test_scenario_8_concurrent_activations_take_one_seat(api):
    _, auth = api.user()
    lic = api.trial(auth)
    devices = [Device() for _ in range(8)]
    with ThreadPoolExecutor(max_workers=8) as pool:
        codes = list(pool.map(lambda d: api.activate(auth, lic["license_id"], d).status_code, devices))
    assert codes.count(201) == 1, codes
    assert all(c == 409 for c in codes if c != 201), codes
    assert api.c.get("/v1/me/licenses", headers=auth).json()[0]["seats_used"] == 1


# ------------------------------------------------------------------ scenario 9: transfer (BT-03.01.20)


def test_scenario_9_device_transfer(api):
    _, auth = api.user()
    lic = api.trial(auth)
    old_pc, new_pc = Device(), Device()
    lease = api.activate(auth, lic["license_id"], old_pc).json()["lease"]
    assert api.deactivate_signed(lease["activation_id"], old_pc).status_code == 204
    assert api.deactivate_signed(lease["activation_id"], old_pc).status_code == 204  # idempotent
    r = api.activate(auth, lic["license_id"], new_pc)
    assert r.status_code == 201
    # the old computer cannot refresh any more
    assert api.refresh(lease["activation_id"], lease["lease_id"], old_pc).status_code == 410


def test_transfer_limit_then_support_reset(api):
    _, auth = api.user()
    lic = api.trial(auth)["license_id"]
    for _ in range(3):
        pc = Device()
        lease = api.activate(auth, lic, pc).json()["lease"]
        assert api.deactivate_signed(lease["activation_id"], pc).status_code == 204
    pc = Device()
    lease = api.activate(auth, lic, pc).json()["lease"]
    r = api.deactivate_signed(lease["activation_id"], pc)
    assert r.status_code == 429 and r.json()["code"] == "BT-LIC-4411"
    csrf = api.admin_login("bt_support")
    assert api.c.post(f"/v1/admin/activations/{lease['activation_id']}/reset", headers=csrf).status_code == 204
    assert api.activate(auth, lic, Device()).status_code == 201


def test_user_can_deactivate_from_account_page(api):
    _, auth = api.user()
    lic = api.trial(auth)
    lease = api.activate(auth, lic["license_id"], Device()).json()["lease"]
    _, stranger = api.user()
    assert api.c.delete(f"/v1/activations/{lease['activation_id']}", headers=stranger).status_code == 404
    assert api.c.delete(f"/v1/activations/{lease['activation_id']}", headers=auth).status_code == 204
    assert api.c.get("/v1/me/activations", headers=auth).json() == []


# ------------------------------------------------------------------ hardware change (BT-03.01.24)


def test_small_hardware_change_keeps_device(api):
    _, auth = api.user()
    pc = Device()
    lease = api.activate(auth, api.trial(auth)["license_id"], pc).json()["lease"]
    pc.components = dict(pc.components, disk="0" * 64)  # new disk: 3 of 4 still match
    r = api.refresh(lease["activation_id"], lease["lease_id"], pc)
    assert r.status_code == 200
    assert r.json()["lease"]["device"]["fingerprint"] == pc.fingerprint


def test_large_hardware_change_needs_transfer(api):
    _, auth = api.user()
    pc = Device()
    lease = api.activate(auth, api.trial(auth)["license_id"], pc).json()["lease"]
    pc.components = {k: "1" * 64 for k in pc.components}
    r = api.refresh(lease["activation_id"], lease["lease_id"], pc)
    assert r.status_code == 409 and r.json()["code"] == "BT-LIC-4413"


# ------------------------------------------------------------------ scenario 13: clock rollback (server view)


def test_scenario_13_device_clock_behind_is_flagged(api, ctx):
    from sqlalchemy import select

    from bt_license_server.models import AuditLog, Lease

    _, auth = api.user()
    pc = Device()
    lease = api.activate(auth, api.trial(auth)["license_id"], pc).json()["lease"]
    behind = (ctx.now() - timedelta(days=3)).isoformat()
    r = api.refresh(lease["activation_id"], lease["lease_id"], pc, device_time=behind)
    assert r.status_code == 200  # the server's time is used for the new lease
    with ctx.db.session() as s:
        assert s.execute(select(Lease.clock_suspect).where(Lease.device_time.is_not(None))).scalar_one() is True
        assert s.execute(select(AuditLog).where(AuditLog.action == "lease.clock_suspect")).first() is not None


# ------------------------------------------------------------------ paid licences, renewal (BT-03.01.21–22)


def _issue(api, csrf, org_id, **kw):
    body = {"organization_id": org_id, "product": "vision-forge", "edition": "professional", "seats": 2,
            "term": "annual", "order_reference": "SAMPLE-ORDER-1", **kw}
    return api.c.post("/v1/admin/licenses", headers={**csrf, "Idempotency-Key": str(uuid.uuid4())}, json=body)


def test_professional_annual_two_seats_and_renewal(api):
    _, auth = api.user()
    csrf = api.admin_login("bt_sales")
    r = _issue(api, csrf, api.org_id(auth))
    assert r.status_code == 201, r.text
    lic = r.json()
    assert iso(lic["expires_at"]) - iso(lic["starts_at"]) == timedelta(days=365)
    leases = [api.activate(auth, lic["license_id"], Device()) for _ in range(3)]
    assert [x.status_code for x in leases] == [201, 201, 409]
    new_exp = (iso(lic["expires_at"]) + timedelta(days=365)).isoformat()
    r = api.c.patch(f"/v1/admin/licenses/{lic['license_id']}", headers=csrf, json={"expires_at": new_exp})
    assert r.status_code == 200 and r.json()["expires_at"].startswith(new_exp[:10])


def test_enterprise_lifetime_has_no_expiry(api):
    _, auth = api.user()
    csrf = api.admin_login("bt_admin")
    lic = _issue(api, csrf, api.org_id(auth), edition="enterprise", term="lifetime").json()
    assert lic["expires_at"] is None
    lease = api.activate(auth, lic["license_id"], Device()).json()["lease"]
    assert lease["license_expires_at"] is None
    assert lease["entitlements"]["forge.export.hailo"] is True


def test_term_must_match_edition(api):
    _, auth = api.user()
    csrf = api.admin_login("bt_admin")
    r = _issue(api, csrf, api.org_id(auth), edition="professional", term="lifetime")
    assert r.status_code == 422 and r.json()["code"] == "BT-LIC-4423"


# ------------------------------------------------------------------ scenario 15: entitlements


def test_scenario_15_custom_entitlement_validated(api):
    _, auth = api.user()
    csrf = api.admin_login("bt_admin")
    org = api.org_id(auth)
    bad_key = _issue(api, csrf, org, edition="enterprise", term="lifetime", custom_entitlements={"forge.nope.x": True})
    assert bad_key.status_code == 422 and bad_key.json()["code"] == "BT-LIC-4422"
    bad_type = _issue(api, csrf, org, edition="enterprise", term="lifetime",
                      custom_entitlements={"forge.workflow.max_ai_nodes": "lots"})
    assert bad_type.status_code == 400
    wrong_product = _issue(api, csrf, org, edition="enterprise", term="lifetime",
                           custom_entitlements={"runtime.api.enabled": True})
    assert wrong_product.status_code == 422
    ok = _issue(api, csrf, org, edition="enterprise", term="lifetime",
                custom_entitlements={"forge.workflow.max_ai_nodes": 50})
    assert ok.status_code == 201
    lease = api.activate(auth, ok.json()["license_id"], Device()).json()["lease"]
    assert lease["entitlements"]["forge.workflow.max_ai_nodes"] == 50


def test_custom_entitlements_need_bt_admin(api):
    _, auth = api.user()
    csrf = api.admin_login("bt_sales")
    r = _issue(api, csrf, api.org_id(auth), edition="enterprise", term="lifetime",
               custom_entitlements={"forge.workflow.max_ai_nodes": 50})
    assert r.status_code == 403


def test_dependency_violation_rejected(api):
    _, auth = api.user()
    csrf = api.admin_login("bt_admin")
    r = _issue(api, csrf, api.org_id(auth), edition="enterprise", term="lifetime",
               custom_entitlements={"forge.workflow.enabled": False})
    assert r.status_code == 422  # workflow features depend on forge.workflow.enabled


# ------------------------------------------------------------------ scenario 17: Runtime Free is independent


def test_scenario_17_runtime_free_needs_no_activation(api):
    cat = api.c.get("/v1/catalog").json()
    free = cat["products"]["vision-runtime"]["runtime-free"]
    assert free["activation_required"] is False
    assert free["entitlements"]["runtime.inference.single_model"] is True
    assert free["entitlements"]["runtime.automation.enabled"] is False
    assert "price" not in json.dumps(cat).lower()


def test_runtime_pro_license_activates_runtime_only(api):
    _, auth = api.user()
    csrf = api.admin_login("bt_admin")
    lic = _issue(api, csrf, api.org_id(auth), product="vision-runtime", edition="runtime-pro").json()
    assert api.activate(auth, lic["license_id"], Device(), product="vision-forge").status_code == 402
    lease = api.activate(auth, lic["license_id"], Device(), product="vision-runtime").json()["lease"]
    assert lease["entitlements"]["runtime.automation.enabled"] is True
