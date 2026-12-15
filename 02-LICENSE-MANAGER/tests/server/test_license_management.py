"""Licence management additions in the admin console (BT-06.01.05). Synthetic data only."""
from __future__ import annotations

import uuid
from datetime import timedelta

LIC = "/v1/admin/licenses"


def _issue(api, csrf, org: str, **extra) -> dict:
    body = {"organization_id": org, "product": "vision-forge", "edition": "professional", "seats": 2, "term": "annual",
            **extra}
    r = api.c.post(LIC, headers={**csrf, "Idempotency-Key": str(uuid.uuid4())}, json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_stale_licence_edit_is_409(api):
    _, auth = api.user()
    org = api.org_id(auth)
    csrf = api.admin_login("bt_sales")
    lic = _issue(api, csrf, org)
    seen = lic["updated_at"]
    assert "." in seen  # full precision, so two saves in the same second still differ
    r = api.c.patch(f"{LIC}/{lic['license_id']}", headers=csrf, json={"seats": 3, "expected_updated_at": seen})
    assert r.status_code == 200 and r.json()["updated_at"] != seen
    stale = api.c.patch(f"{LIC}/{lic['license_id']}", headers=csrf, json={"seats": 5, "expected_updated_at": seen})
    assert stale.status_code == 409 and stale.json()["code"] == "BT-LIC-4429"
    assert api.c.get(f"{LIC}/{lic['license_id']}").json()["seats"] == 3
    # without expected_updated_at the BT-03 behaviour is unchanged
    assert api.c.patch(f"{LIC}/{lic['license_id']}", headers=csrf, json={"seats": 4}).status_code == 200


def test_order_reference_can_be_corrected_and_is_audited(api):
    _, auth = api.user()
    org = api.org_id(auth)
    csrf = api.admin_login("bt_sales")
    lic = _issue(api, csrf, org, order_reference="PO-SAMPLE-1")
    r = api.c.patch(f"{LIC}/{lic['license_id']}", headers=csrf, json={"order_reference": "  PO-SAMPLE-2 "})
    assert r.status_code == 200 and r.json()["order_reference"] == "PO-SAMPLE-2"
    assert api.c.patch(f"{LIC}/{lic['license_id']}", headers=csrf, json={"order_reference": "x" * 101}).status_code == 400
    d = api.c.get(f"{LIC}/{lic['license_id']}").json()
    upd = [h for h in d["history"] if h["action"] == "license.update"]
    assert upd[0]["actions"] == ["order_reference"] and upd[0]["actor"].startswith("staff-")
    assert d["history"][-1]["action"] == "license.issue"


def test_history_is_visible_to_support(api):
    _, auth = api.user()
    lic = api.trial(auth)
    api.admin_login("bt_support")
    hist = api.c.get(f"{LIC}/{lic['license_id']}").json()["history"]
    assert any(h["action"] == "license.trial_start" for h in hist)


def test_expiring_filter(api):
    _, auth = api.user()
    org = api.org_id(auth)
    csrf = api.admin_login("bt_admin")
    soon = _issue(api, csrf, org)
    later = _issue(api, csrf, org)
    now = api.ctx.now()
    api.c.patch(f"{LIC}/{soon['license_id']}", headers=csrf, json={"expires_at": (now + timedelta(days=10)).isoformat()})
    api.c.patch(f"{LIC}/{later['license_id']}", headers=csrf, json={"expires_at": (now + timedelta(days=200)).isoformat()})
    ids = [i["license_id"] for i in api.c.get(LIC, params={"expiring_within_days": 30}).json()["items"]]
    assert ids == [soon["license_id"]]
    api.c.patch(f"{LIC}/{soon['license_id']}", headers=csrf, json={"status": "suspended", "reason": "sample"})
    assert api.c.get(LIC, params={"expiring_within_days": 30}).json()["total"] == 0  # only active licences
    for bad in (0, 366, "x"):
        assert api.c.get(LIC, params={"expiring_within_days": bad}).status_code == 400


def test_filter_by_organization_does_not_mix_similar_names(api):
    _, a = api.user()
    _, b = api.user()  # both organizations are called "Sample Org"
    oa, ob = api.org_id(a), api.org_id(b)
    csrf = api.admin_login("bt_admin")
    la = _issue(api, csrf, oa)
    _issue(api, csrf, ob)
    assert [i["license_id"] for i in api.c.get(LIC, params={"organization_id": oa}).json()["items"]] == [la["license_id"]]


def test_support_cannot_change_licences(api):
    _, auth = api.user()
    lic = api.trial(auth)
    csrf = api.admin_login("bt_support")
    assert api.c.patch(f"{LIC}/{lic['license_id']}", headers=csrf, json={"order_reference": "x"}).status_code == 403
