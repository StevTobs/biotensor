"""BT-06.03.10 Auto Update / BT-06.03.11 Update Signature Verification from the Forge engine host.

The update offer comes from the real License Server app (in-process) with SAMPLE releases; the host must pass it on
only after the SDK verified it, and must refuse a tampered offer."""
from __future__ import annotations

import hashlib
import uuid

import pytest
from bt_license_server.models import Release

from bt_forge_host.license_service import NETWORK_UNAVAILABLE, UPDATE_REJECTED
from bt_forge_host.rpc import INVALID_PARAMS, RpcError

from .conftest import Offline

SHA = hashlib.sha256(b"sample installer (not a real program)").hexdigest()


def _publish(ctx, version: str, *, channel: str = "stable", min_supported: str | None = None) -> None:
    now = ctx.now()
    with ctx.db.session() as s:
        s.add(Release(id=uuid.uuid4(), product="vision-forge", version=version, channel=channel, status="published",
                      files=[{"platform": "windows-x64", "file_name": f"BIOTENSOR-Vision-Forge-Setup-{version}.exe",
                              "sha256": SHA, "size": 37}],
                      release_notes=f"Sample notes {version}", min_supported_version=min_supported,
                      row_version=1, created_at=now, updated_at=now, published_at=now))


@pytest.fixture
def pc(computer):
    return computer()


def _svc(computer, version: str = "0.1.0"):
    svc = computer.service()
    svc.app_version = version
    return svc


def err(excinfo: pytest.ExceptionInfo[RpcError]) -> str | int:
    return (excinfo.value.data or {}).get("code", excinfo.value.code)


def test_no_release_means_up_to_date(pc):
    out = _svc(pc).check_update({})
    assert out == {"update_available": False, "current_version": "0.1.0", "latest": None}


def test_newer_release_is_offered_with_checksum(pc, ctx):
    _publish(ctx, "0.2.0")
    out = _svc(pc).check_update({})
    assert out["update_available"] is True and out["latest"]["version"] == "0.2.0"
    assert out["latest"]["mandatory"] is False and out["latest"]["files"][0]["sha256"] == SHA
    assert out["latest"]["download_page"].endswith("/download/")
    _publish(ctx, "0.3.0-beta.1", channel="beta")
    assert _svc(pc).check_update({})["latest"]["version"] == "0.2.0"
    assert _svc(pc).check_update({"channel": "beta"})["latest"]["version"] == "0.3.0-beta.1"


def test_mandatory_when_this_version_is_no_longer_supported(pc, ctx):
    _publish(ctx, "0.2.0", min_supported="0.1.5")
    assert _svc(pc).check_update({})["latest"]["mandatory"] is True


def test_only_the_version_is_sent(pc, ctx):
    _publish(ctx, "0.2.0")
    pc.recorder.requests.clear()
    _svc(pc).check_update({})
    sent = [(m, p, b) for m, p, b in pc.recorder.requests if "updates" in p]
    assert sent == [("GET", "/v1/updates/vision-forge", b"")]


def test_tampered_offer_is_rejected(pc, ctx, monkeypatch):
    from bt_license_client import LicenseClient

    _publish(ctx, "0.2.0")
    real = LicenseClient._request

    def tamper(self, method, path, **kw):
        r = real(self, method, path, **kw)
        if "/v1/updates/" in path:
            doc = r.json()
            doc["latest"]["files"][0]["sha256"] = "0" * 64  # attacker swaps the installer
            r._content = __import__("json").dumps(doc).encode()
        return r

    monkeypatch.setattr(LicenseClient, "_request", tamper)
    with pytest.raises(RpcError) as e:
        _svc(pc).check_update({})
    assert err(e) == UPDATE_REJECTED


def test_offline_and_bad_channel(pc):
    pc.network = Offline()
    with pytest.raises(RpcError) as e:
        _svc(pc).check_update({})
    assert err(e) == NETWORK_UNAVAILABLE
    with pytest.raises(RpcError) as e:
        _svc(pc).check_update({"channel": "nightly"})
    assert e.value.code == INVALID_PARAMS
