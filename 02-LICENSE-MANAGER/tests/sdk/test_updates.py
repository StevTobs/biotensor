"""BT-06.02.30 Secure Update: the client verifies the signed update manifest and the installer. SAMPLE releases."""
from __future__ import annotations

import copy
import hashlib
import uuid
from datetime import timedelta

import httpx
import pytest

from bt_license_client import NetworkError
from bt_license_client.updates import UpdateRejected, verify_installer, verify_update_manifest

from .test_client import Offline, make_client, pinned  # noqa: F401 (fixture)

REL = "/v1/admin/releases"
PAYLOAD = b"BIOTENSOR sample installer bytes (not a real program)"
SHA = hashlib.sha256(PAYLOAD).hexdigest()


def _release(api, version: str, **extra) -> None:
    csrf = getattr(api, "_rel_csrf", None) or api.admin_login("bt_admin")
    api._rel_csrf = csrf
    files = [{"platform": "windows-x64", "file_name": f"BIOTENSOR-Sample-{version}.exe", "sha256": SHA,
              "size": len(PAYLOAD)}]
    r = api.c.post(REL, headers={**csrf, "Idempotency-Key": str(uuid.uuid4())},
                   json={"product": "vision-forge", "version": version, "files": files, **extra})
    assert r.status_code == 201, r.text
    rel = r.json()
    r = api.c.post(f"{REL}/{rel['release_id']}/publish", headers=csrf, json={"row_version": rel["row_version"]})
    assert r.status_code == 200, r.text


def _manifest(api, current="1.0.0"):
    return api.c.get("/v1/updates/vision-forge", params={"current": current}).json()


def test_client_accepts_a_genuine_offer_and_up_to_date(api, pinned):  # noqa: F811
    _release(api, "1.1.0")
    client = make_client(api, pinned)
    latest = client.check_update("1.0.0")
    assert latest["version"] == "1.1.0" and latest["files"][0]["sha256"] == SHA and latest["mandatory"] is False
    assert client.check_update("1.1.0") is None


@pytest.mark.parametrize("label,mutate,reason", [
    ("version changed", lambda m: m["latest"].update(version="9.9.9"), "signature"),
    ("checksum changed", lambda m: m["latest"]["files"][0].update(sha256="0" * 64), "signature"),
    ("mandatory flag added", lambda m: m.update(mandatory=True), "signature"),
    ("signature removed", lambda m: m.pop("signature"), "signature"),
    ("unknown key", lambda m: m.update(key_id="attacker-key"), "unknown signing key"),
    ("not a manifest", lambda m: m.update(type="bt.lease"), "not an update manifest"),
])
def test_tampered_manifests_are_rejected(api, pinned, label, mutate, reason):  # noqa: F811
    _release(api, "1.1.0")
    m = copy.deepcopy(_manifest(api))
    mutate(m)
    with pytest.raises(UpdateRejected, match=reason):
        verify_update_manifest(m, pinned, product="vision-forge", current="1.0.0", platform="windows-x64",
                               now=api.ctx.now())


def test_replayed_expired_or_misdirected_manifests_are_rejected(api, pinned):  # noqa: F811
    _release(api, "1.1.0")
    m = _manifest(api)
    args = {"product": "vision-forge", "platform": "windows-x64"}
    with pytest.raises(UpdateRejected, match="expired"):
        verify_update_manifest(m, pinned, current="1.0.0", now=api.ctx.now() + timedelta(days=2), **args)
    with pytest.raises(UpdateRejected, match="another product"):  # an old answer replayed to a newer app
        verify_update_manifest(m, pinned, current="1.0.5", now=api.ctx.now(), **args)
    with pytest.raises(UpdateRejected, match="another product"):
        verify_update_manifest(m, pinned, product="vision-runtime", platform="windows-x64", current="1.0.0",
                               now=api.ctx.now())


def test_downgrade_is_refused_even_if_signed(api, pinned):  # noqa: F811
    from bt_license_server.services import licensing
    from bt_license_server.signing import canonical_json

    _release(api, "1.1.0")
    m = {k: v for k, v in _manifest(api).items() if k != "signature"}
    m.update(current_version="2.0.0")  # signed by the real key, but offers 1.1.0 to a 2.0.0 install
    with api.ctx.db.session() as s:
        key = licensing.active_signing_key(api.ctx, s)
    m["signature"] = key.sign(b"BT-UPDATE-MANIFEST-V1\n" + canonical_json(m))
    with pytest.raises(UpdateRejected, match="downgrade"):
        verify_update_manifest(m, pinned, product="vision-forge", current="2.0.0", platform="windows-x64",
                               now=api.ctx.now())


def test_installer_checksum_and_size(tmp_path):
    good = tmp_path / "setup.exe"
    good.write_bytes(PAYLOAD)
    verify_installer(good, SHA, len(PAYLOAD))
    bad = tmp_path / "evil.exe"
    bad.write_bytes(PAYLOAD[:-1] + b"!")
    with pytest.raises(UpdateRejected, match="checksum"):
        verify_installer(bad, SHA)
    with pytest.raises(UpdateRejected, match="size"):
        verify_installer(bad, SHA, len(PAYLOAD) + 1)


def test_offline_update_check_is_a_network_error(api, pinned):  # noqa: F811
    client = make_client(api, pinned, http=httpx.Client(transport=Offline(), base_url="http://testserver"))
    with pytest.raises(NetworkError):
        client.check_update("1.0.0")
