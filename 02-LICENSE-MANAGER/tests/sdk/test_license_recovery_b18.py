"""B-18: a licence file that cannot be read does not lock the user out (real server app, in process; sample data).

The store is replaced only after the server issued a lease for a new device key and the lease verifies. A failed
or interrupted activation leaves the file byte for byte as it was. Only non-secret facts about the damaged file
are kept. Nothing here talks to a production server.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest

from bt_license_client import STORE_UNREADABLE, LicenseError, SecureStore, State
from bt_license_client import store as store_module

from ..conftest import PASSWORD
from .test_client import forge_trial, make_client
from .test_store_busy import hold


@pytest.fixture
def pinned(ctx):
    """The server's active lease key, pinned in the app (same as test_client.pinned)."""
    from bt_license_server import keys as server_keys

    with ctx.db.session() as s:
        k = server_keys.active_key(s)
        return {k.key_id: k.public_key}


def damaged_trial(api, pinned, tmp_path: Path, damage: bytes | None = None, dpapi: bool = False,
                  reset: bool = True):
    """An activated trial whose store then becomes unreadable. Returns (new client, store path, lic, email).

    The server knows a computer by its device key, so a lost key needs a free seat: `reset` does what the
    organisation's account administrator / BIOTENSOR support does for this computer (POST .../reset)."""
    store = SecureStore(tmp_path / "license.dat", use_dpapi=dpapi)
    old, _st, lic, email = forge_trial(api, pinned, store=store)
    if reset:
        activation_id = store.load()["lease"]["activation_id"]
        csrf = api.admin_login("bt_admin")
        assert api.c.post(f"/v1/admin/activations/{activation_id}/reset", headers=csrf).status_code == 204
    good = (tmp_path / "license.dat").read_bytes()
    (tmp_path / "license.dat").write_bytes(good[: len(good) // 2] if damage is None else damage)
    # the app restarts: a new client on the same computer (same components) and the same file
    client = make_client(api, pinned, store=SecureStore(tmp_path / "license.dat", use_dpapi=dpapi),
                         comps=old.components)
    return client, tmp_path / "license.dat", lic, email


def notes(path: Path) -> list[dict]:
    p = path.with_name(path.name + ".damaged.json")
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else []


def test_missing_file_is_not_activated_and_activates(api, pinned, tmp_path):
    client = make_client(api, pinned, store=SecureStore(tmp_path / "license.dat", use_dpapi=False))
    assert client.status().state == State.NOT_ACTIVATED
    email = api.register()
    client.sign_in(email, PASSWORD)
    assert client.activate(client.start_trial()["license_id"]).state == State.ACTIVE
    assert notes(tmp_path / "license.dat") == []


@pytest.mark.parametrize("kind", ["truncated", "garbage", "empty"])
def test_unreadable_file_is_explained_then_replaced_by_a_new_activation(api, pinned, tmp_path, kind):
    damage = {"truncated": None, "garbage": b"\x00\xffnot a licence", "empty": b""}[kind]
    client, path, lic, email = damaged_trial(api, pinned, tmp_path, damage)
    before = path.read_bytes()
    st = client.status()
    assert st.state == State.INVALID and st.reason.startswith(STORE_UNREADABLE)
    assert not st.has("forge.task.classification")  # never usable while unreadable
    client.sign_in(email, PASSWORD)
    st = client.activate(lic["license_id"], label="Sample PC")
    assert st.state == State.ACTIVE and st.has("forge.task.classification")
    data = SecureStore(path, use_dpapi=False).load()
    assert data["device_key"].startswith("-----BEGIN PRIVATE KEY-----") and data["lease"]["signature"]
    # the lease is bound to this computer's fingerprint and to the new key (status above verified it)
    from bt_license_client.fingerprint import fingerprint

    assert data["lease"]["device"]["fingerprint"] == fingerprint(client.components)
    note = notes(path)[-1]
    import hashlib

    assert note["size"] == len(before) and note["sha256"] == hashlib.sha256(before).hexdigest()
    raw_note = path.with_name("license.dat.damaged.json").read_text(encoding="utf-8")
    assert "PRIVATE KEY" not in raw_note and "signature" not in raw_note and PASSWORD not in raw_note
    # the app keeps working after a restart
    again = make_client(api, pinned, store=SecureStore(path, use_dpapi=False), comps=client.components)
    assert again.status().state == State.ACTIVE


def test_no_free_seat_is_refused_by_the_server_and_the_file_is_untouched(api, pinned, tmp_path):
    # device binding is the server's: a new device key is a new computer and needs a seat
    client, path, lic, email = damaged_trial(api, pinned, tmp_path, reset=False)
    before = path.read_bytes()
    client.sign_in(email, PASSWORD)
    with pytest.raises(LicenseError) as e:
        client.activate(lic["license_id"])
    assert e.value.code == "BT-LIC-4409"
    assert path.read_bytes() == before and notes(path) == []
    assert client.status().state == State.INVALID


def test_failed_reactivation_leaves_the_file_untouched(api, pinned, tmp_path):
    client, path, _lic, email = damaged_trial(api, pinned, tmp_path)
    before = path.read_bytes()
    client.sign_in(email, PASSWORD)
    with pytest.raises(LicenseError) as e:
        client.activate("00000000-0000-4000-8000-000000000000")
    assert e.value.code == "BT-LIC-0404"
    assert path.read_bytes() == before and notes(path) == []
    assert client.status().state == State.INVALID


def test_ended_licence_is_not_accepted_and_nothing_is_extended(api, pinned, tmp_path):
    client, path, lic, email = damaged_trial(api, pinned, tmp_path)
    api.travel(120)  # the 90-day sample trial has ended
    before = path.read_bytes()
    client.sign_in(email, PASSWORD)
    try:
        st = client.activate(lic["license_id"])
    except LicenseError:
        assert path.read_bytes() == before and notes(path) == []  # refused by the server: file untouched
    else:
        # if the server issues a lease for an ended licence it is expired: no usable state, nothing extended
        assert st.state == State.EXPIRED and not st.state.usable
        assert not st.has("forge.task.classification")
        assert st.license_expires_at is not None and st.license_expires_at <= client.clock()


def test_interrupted_replacement_keeps_the_old_file_and_a_retry_uses_the_same_key(api, pinned, tmp_path,
                                                                                   monkeypatch):
    client, path, lic, email = damaged_trial(api, pinned, tmp_path)
    before = path.read_bytes()
    client.sign_in(email, PASSWORD)
    real_replace = os.replace
    calls = {"n": 0}

    def cut(src, dst):  # the computer loses power right before the new file takes the old one's place
        if Path(dst) == path:
            calls["n"] += 1
            raise OSError(5, "simulated failure while replacing the licence file")
        return real_replace(src, dst)

    monkeypatch.setattr(store_module.os, "replace", cut)
    with pytest.raises(OSError):
        client.activate(lic["license_id"])
    assert calls["n"] == 1 and path.read_bytes() == before
    assert not [p.name for p in tmp_path.iterdir() if p.name.startswith(".bt-license-") and "note" not in p.name]
    spare = client._spare_key
    assert spare is not None
    monkeypatch.setattr(store_module.os, "replace", real_replace)
    assert client.activate(lic["license_id"]).state == State.ACTIVE  # same key: the same seat, not a second one
    assert client._spare_key is None
    assert SecureStore(path, use_dpapi=False).load()["lease"]["device"]["public_key"] == \
        __import__("bt_license_client").crypto.public_key_b64(spare)


def test_tampered_lease_in_a_readable_file_reactivates_with_the_same_device_key(api, pinned, tmp_path):
    store = SecureStore(tmp_path / "license.dat", use_dpapi=False)
    client, _st, lic, email = forge_trial(api, pinned, store=store)
    data = store.load()
    key = data["device_key"]
    data["lease"]["entitlements"]["forge.task.segmentation"] = True  # edited by hand
    store.save(data)
    st = client.status()
    assert st.state == State.INVALID and not st.reason.startswith(STORE_UNREADABLE)
    client.sign_in(email, PASSWORD)
    assert client.activate(lic["license_id"]).state == State.ACTIVE
    assert store.load()["device_key"] == key and notes(store.path) == []


@pytest.mark.skipif(sys.platform != "win32", reason="Windows file sharing")
def test_file_held_by_another_program_during_replacement_keeps_it(api, pinned, tmp_path, monkeypatch):
    client, path, lic, email = damaged_trial(api, pinned, tmp_path)
    before = path.read_bytes()
    client.sign_in(email, PASSWORD)
    monkeypatch.setattr(store_module, "BUSY_RETRY_SECONDS", 0.5)
    p = hold(path, 4.0, share=1)  # read sharing only: replacing it is refused
    try:
        with pytest.raises(PermissionError):
            client.activate(lic["license_id"])
    finally:
        p.wait(timeout=30)
    assert path.read_bytes() == before
    assert client.activate(lic["license_id"]).state == State.ACTIVE  # once the other program let go


@pytest.mark.skipif(sys.platform != "win32", reason="DPAPI is Windows only")
def test_file_from_another_windows_account_is_unreadable_and_recovers(api, pinned, tmp_path):
    # bytes DPAPI cannot open for this account (like a file copied from another user or computer)
    client, path, lic, email = damaged_trial(api, pinned, tmp_path, damage=os.urandom(300), dpapi=True)
    st = client.status()
    assert st.state == State.INVALID and st.reason.startswith(STORE_UNREADABLE)
    client.sign_in(email, PASSWORD)
    assert client.activate(lic["license_id"]).state == State.ACTIVE
    raw = path.read_bytes()
    assert b"PRIVATE KEY" not in raw  # still encrypted at rest
