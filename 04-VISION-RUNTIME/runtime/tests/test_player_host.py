"""Runtime Player host (JSON-RPC over stdio): the requests the desktop app sends, and the failure cases.

Test packages come from conftest.py (hand-written graphs, TEST DATA ONLY).
"""

from __future__ import annotations

import io
import itertools
import json
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from bt_license_client.client import RUNTIME_FREE_ENTITLEMENTS, NetworkError
from conftest import picture
from test_runtime import PRO, FakeLicensing

from biotensor_runtime import gpu_pack
from biotensor_runtime.licensing import Licensing, RuntimeConfig
from biotensor_runtime.player_host import Host, main


class Out(io.StringIO):
    def messages(self) -> list[dict[str, Any]]:
        return [json.loads(x) for x in self.getvalue().splitlines() if x.strip()]


def make_host(tmp_path: Path, licensing: Any = None, **kw: Any) -> tuple[Host, Out]:
    out = Out()
    host = Host(
        config_path=None, data_dir=tmp_path / "data", out=out, licensing=licensing or FakeLicensing(RUNTIME_FREE_ENTITLEMENTS), **kw
    )
    return host, out


_IDS = itertools.count(1)


def call(host: Host, out: Out, method: str, params: dict[str, Any] | None = None, timeout: float = 30) -> dict[str, Any]:
    rid = next(_IDS)
    host.handle(json.dumps({"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}}))
    end = time.time() + timeout
    while time.time() < end:
        for m in out.messages():
            if m.get("id") == rid:
                return m
        time.sleep(0.01)
    raise AssertionError(f"no answer to {method}")


def ok(m: dict[str, Any]) -> Any:
    assert "result" in m, m
    return m["result"]


def err(m: dict[str, Any]) -> str:
    assert "error" in m, m
    return m["error"]["data"]["code"]


def wait_status(out: Out, states: set[str], timeout: float = 30) -> dict[str, Any]:
    end = time.time() + timeout
    while time.time() < end:
        for m in out.messages():
            if m.get("method") == "stream.status" and m["params"]["state"] in states:
                return m["params"]
        time.sleep(0.02)
    raise AssertionError(f"no stream status in {states}")


def save(tmp: Path, name: str, color: tuple[int, int, int]) -> Path:
    p = tmp / name
    picture(color).save(p)
    return p


# ---------------------------------------------------------------- basics


def test_hello_reports_free_and_cpu(tmp_path: Path) -> None:
    host, out = make_host(tmp_path)
    h = ok(call(host, out, "hello"))
    assert h["licence"]["edition"] == "free"
    assert h["gpu_pack_active"] is False
    assert h["model"] is None


def test_unknown_method_and_bad_json(tmp_path: Path) -> None:
    host, out = make_host(tmp_path)
    host.handle("not json")
    host.handle(json.dumps({"jsonrpc": "2.0", "id": 7, "method": "os.system", "params": {}}))
    msgs = out.messages()
    assert msgs[0]["error"]["code"] == -32700
    assert msgs[1]["error"]["code"] == -32601


@pytest.mark.parametrize("task", ["classification", "detection", "instance-segmentation"])
def test_open_and_infer_image(tmp_path: Path, make_pkg: Any, task: str) -> None:
    host, out = make_host(tmp_path)
    info = ok(call(host, out, "model.open", {"path": str(make_pkg(task)), "device": "cpu"}))
    assert info["task"] == task and info["backend"] == "onnx/cpu" and info["default_threshold"] == 0.5
    r = ok(call(host, out, "infer.image", {"path": str(save(tmp_path, "red.png", (230, 10, 10)))}))
    assert r["frame"]["w"] == 100 and r["frame"]["jpeg"]
    top = r["result"]["results"][0]
    assert top["class_name"] == "red"
    if task != "classification":
        assert "box" in top
        # decoded down to the slider minimum: low scores are there for the slider to hide
        assert min(x["score"] for x in r["result"]["results"]) >= 0.05
    if task == "instance-segmentation":
        assert "mask_rle" in top


def test_infer_before_open_and_missing_file(tmp_path: Path, make_pkg: Any) -> None:
    host, out = make_host(tmp_path)
    assert err(call(host, out, "infer.image", {"path": str(save(tmp_path, "a.png", (1, 2, 3)))})) == "BT-RUN-0304"
    assert err(call(host, out, "model.open", {"path": str(tmp_path / "none.btpkg")})) == "BT-RUN-0303"
    assert err(call(host, out, "model.open", {"path": "relative.btpkg"})) == "BT-RUN-0306"
    assert err(call(host, out, "model.open", {"path": str(make_pkg("detection")), "device": "tpu"})) == "BT-RUN-0306"


def test_broken_package_is_refused(tmp_path: Path, make_pkg: Any) -> None:
    pkg = make_pkg("detection")
    data = bytearray(pkg.read_bytes())
    data[len(data) // 2] ^= 0xFF
    pkg.write_bytes(bytes(data))
    host, out = make_host(tmp_path)
    m = call(host, out, "model.open", {"path": str(pkg)})
    assert err(m).startswith("BT-RUN-02")
    assert str(tmp_path) not in json.dumps(m)  # no full path in the error


def test_not_a_package_is_refused(tmp_path: Path) -> None:
    p = tmp_path / "model.btpkg"
    p.write_bytes(b"this is not a zip")
    host, out = make_host(tmp_path)
    assert err(call(host, out, "model.open", {"path": str(p)})).startswith("BT-RUN-02")


def test_untrusted_signature_refused_when_required(tmp_path: Path, make_pkg: Any, signing_key: Any) -> None:
    cfg = tmp_path / "cfg.json"
    cfg.write_text(json.dumps({"packages": {"trusted_keys": {"other": "AAAA"}, "require_trusted": True}}))
    out = Out()
    host = Host(config_path=cfg, data_dir=tmp_path / "d", out=out, licensing=FakeLicensing(RUNTIME_FREE_ENTITLEMENTS))
    assert err(call(host, out, "model.open", {"path": str(make_pkg("detection", key=signing_key))})).startswith("BT-RUN-02")


def test_package_newer_than_runtime_is_refused(tmp_path: Path, make_pkg: Any) -> None:
    import zipfile

    pkg = make_pkg("classification")
    with zipfile.ZipFile(pkg) as z:
        items = {n: z.read(n) for n in z.namelist()}
    man = json.loads(items["manifest.json"])
    man["runtime"]["min_version"] = "99.0.0"
    items["manifest.json"] = json.dumps(man).encode()
    with zipfile.ZipFile(pkg, "w") as z:
        for n, b in items.items():
            z.writestr(n, b)
    host, out = make_host(tmp_path)
    assert err(call(host, out, "model.open", {"path": str(pkg)})) == "BT-RUN-0203"


def test_gpu_requested_without_gpu(tmp_path: Path, make_pkg: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    import onnxruntime as ort

    monkeypatch.setattr(ort, "get_available_providers", lambda: ["CPUExecutionProvider"])
    host, out = make_host(tmp_path)
    m = call(host, out, "model.open", {"path": str(make_pkg("classification")), "device": "gpu"})
    assert err(m) == "BT-RUN-0301"


def test_pro_package_needs_pro(tmp_path: Path, make_pkg: Any) -> None:
    pkg = make_pkg("detection", requires=["runtime.automation.enabled"])
    host, out = make_host(tmp_path)
    assert err(call(host, out, "model.open", {"path": str(pkg)})) == "BT-RUN-0204"
    host, out = make_host(tmp_path, FakeLicensing(PRO))
    ok(call(host, out, "model.open", {"path": str(pkg)}))


def test_opening_a_second_model_replaces_the_first(tmp_path: Path, make_pkg: Any) -> None:
    host, out = make_host(tmp_path)
    ok(call(host, out, "model.open", {"path": str(make_pkg("detection"))}))
    info = ok(call(host, out, "model.open", {"path": str(make_pkg("classification"))}))  # Free: one model at a time
    assert info["task"] == "classification"
    ok(call(host, out, "model.close"))
    assert err(call(host, out, "infer.image", {"path": str(save(tmp_path, "a.png", (1, 2, 3)))})) == "BT-RUN-0304"


# ---------------------------------------------------------------- licence


class FakeClient:
    def __init__(self, *, fail: Exception | None = None) -> None:
        self.fail = fail
        self.signed: tuple[str, str] | None = None
        self.activated: str | None = None

    def status(self) -> Any:
        from bt_license_client.client import LicenseStatus, State

        if self.activated:
            return LicenseStatus(State.ACTIVE, edition="runtime-pro", entitlements=PRO, expires_at=None)
        return LicenseStatus(State.NOT_ACTIVATED)

    def runtime_entitlements(self) -> dict[str, Any]:
        return dict(PRO) if self.activated else dict(RUNTIME_FREE_ENTITLEMENTS)

    def sign_in(self, email: str, password: str) -> None:
        if self.fail:
            raise self.fail
        self.signed = (email, password)

    def licenses(self) -> list[dict[str, Any]]:
        return [
            {"license_id": "L1", "product": "vision-runtime", "edition": "runtime-pro", "status": "active", "updated_at": "x"},
            {"license_id": "L2", "product": "vision-forge", "edition": "professional", "status": "active"},
        ]

    def activate(self, license_id: str, label: str | None = None) -> None:
        self.activated = license_id

    def check_now(self) -> None:
        if self.fail:
            raise self.fail

    def deactivate(self) -> None:
        self.activated = None


def lic_with(tmp_path: Path, client: Any, **cfg: Any) -> Licensing:
    return Licensing(RuntimeConfig(**cfg), tmp_path, client=client)


def test_activate_runtime_pro(tmp_path: Path) -> None:
    client = FakeClient()
    host, out = make_host(tmp_path, lic_with(tmp_path, client))
    rows = ok(call(host, out, "license.sign_in", {"email": "a@example.com", "password": "pw"}))["licenses"]
    assert [r["license_id"] for r in rows] == ["L1"]  # Forge licences are not offered
    assert "updated_at" not in rows[0]
    st = ok(call(host, out, "license.activate", {"license_id": "L1"}))
    assert st["edition"] == "pro" and st["state"] == "active"
    assert ok(call(host, out, "license.deactivate"))["edition"] == "free"
    assert "pw" not in out.getvalue()  # the password is never echoed


def test_licence_server_unreachable(tmp_path: Path) -> None:
    host, out = make_host(tmp_path, lic_with(tmp_path, FakeClient(fail=NetworkError("down"))))
    assert err(call(host, out, "license.sign_in", {"email": "a@example.com", "password": "pw"})) == "BT-RUN-0401"
    assert err(call(host, out, "license.refresh")) == "BT-RUN-0401"


def test_licence_not_configured(tmp_path: Path) -> None:
    host, out = make_host(tmp_path, Licensing(RuntimeConfig(), tmp_path))
    assert err(call(host, out, "license.sign_in", {"email": "a@example.com", "password": "pw"})) == "BT-RUN-0306"
    assert ok(call(host, out, "license.status"))["edition"] == "free"


def test_expired_pro_falls_back_to_free(tmp_path: Path, make_pkg: Any) -> None:
    from bt_license_client.client import LicenseStatus, State

    class Expired(FakeClient):
        def status(self) -> Any:
            return LicenseStatus(State.EXPIRED, edition="runtime-pro", entitlements=PRO, reason="licence ended")

        def runtime_entitlements(self) -> dict[str, Any]:
            return dict(RUNTIME_FREE_ENTITLEMENTS)

    host, out = make_host(tmp_path, lic_with(tmp_path, Expired()))
    st = ok(call(host, out, "license.status"))
    assert st["edition"] == "free" and st["state"] == "expired"
    ok(call(host, out, "model.open", {"path": str(make_pkg("detection"))}))  # Free keeps working
    assert (
        err(call(host, out, "model.open", {"path": str(make_pkg("detection", requires=["runtime.automation.enabled"]))})) == "BT-RUN-0204"
    )


def test_d10_setting_requires_activation(tmp_path: Path, make_pkg: Any) -> None:
    client = FakeClient()
    host, out = make_host(tmp_path, lic_with(tmp_path, client, free_requires_activation=True))
    assert ok(call(host, out, "hello"))["licence"]["free_requires_activation"] is True
    assert err(call(host, out, "model.open", {"path": str(make_pkg("detection"))})) == "BT-RUN-0204"
    client.activated = "L1"
    ok(call(host, out, "model.open", {"path": str(make_pkg("detection"))}))


def test_d10_setting_read_from_config(tmp_path: Path) -> None:
    cfg = tmp_path / "c.json"
    cfg.write_text(json.dumps({"runtime": {"free_requires_activation": True}}))
    assert RuntimeConfig.load(cfg).free_requires_activation is True
    cfg.write_text(json.dumps({"runtime": {"free_requires_activation": "yes"}}))
    assert RuntimeConfig.load(cfg).free_requires_activation is False  # only a real true turns it on


# ---------------------------------------------------------------- streams, results


def test_folder_stream_threshold_export_and_save(tmp_path: Path, make_pkg: Any) -> None:
    folder = tmp_path / "pics"
    folder.mkdir()
    save(folder, "1.png", (230, 10, 10))
    save(folder, "2.png", (10, 230, 10))
    (folder / "3.png").write_bytes(b"broken")
    host, out = make_host(tmp_path)
    ok(call(host, out, "model.open", {"path": str(make_pkg("detection"))}))
    ok(call(host, out, "stream.start", {"kind": "folder", "path": str(folder)}))
    end = wait_status(out, {"ended", "error"})
    assert end["state"] == "ended" and end["count"] == 2
    frames = [m["params"] for m in out.messages() if m.get("method") == "stream.frame"]
    assert [f["result"]["image_name"] for f in frames] == ["1.png", "2.png"]
    assert any(m.get("method") == "stream.status" and m["params"]["state"] == "skipped" for m in out.messages())

    csv_path, json_path, jpg = tmp_path / "r.csv", tmp_path / "r.json", tmp_path / "shot.jpg"
    low = ok(call(host, out, "session.export", {"path": str(csv_path), "format": "csv", "threshold": 0.05}))
    high = ok(call(host, out, "session.export", {"path": str(json_path), "format": "json", "threshold": 0.99}))
    assert low["results"] > high["results"]
    doc = json.loads(json_path.read_text(encoding="utf-8"))
    assert doc["format"] == "biotensor-runtime-results" and len(doc["items"]) == 2
    assert all(r["score"] >= 0.99 for i in doc["items"] for r in i["results"])
    assert csv_path.read_text(encoding="utf-8").splitlines()[0].startswith("image,class_id")
    ok(call(host, out, "result.save_image", {"path": str(jpg), "threshold": 0.5}))
    assert jpg.read_bytes()[:2] == b"\xff\xd8"
    assert not list(tmp_path.glob("*.part"))


def test_export_errors(tmp_path: Path, make_pkg: Any) -> None:
    host, out = make_host(tmp_path)
    ok(call(host, out, "model.open", {"path": str(make_pkg("classification"))}))
    assert err(call(host, out, "session.export", {"path": str(tmp_path / "r.csv"), "format": "csv"})) == "BT-RUN-0306"
    ok(call(host, out, "infer.image", {"path": str(save(tmp_path, "a.png", (230, 10, 10)))}))
    assert err(call(host, out, "session.export", {"path": str(tmp_path / "no" / "r.csv"), "format": "csv"})) == "BT-RUN-0307"
    assert err(call(host, out, "session.export", {"path": str(tmp_path / "r.x"), "format": "xml"})) == "BT-RUN-0306"
    assert err(call(host, out, "session.export", {"path": str(tmp_path / "r.csv"), "format": "csv", "threshold": 2})) == "BT-RUN-0306"


def test_video_stream_and_stop(tmp_path: Path, make_pkg: Any) -> None:
    cv2 = pytest.importorskip("cv2")
    video = tmp_path / "clip.avi"
    w = cv2.VideoWriter(str(video), cv2.VideoWriter_fourcc(*"MJPG"), 10, (64, 48))
    for i in range(30):
        w.write(np.full((48, 64, 3), (10, 10, 200 if i % 2 else 20), np.uint8))
    w.release()
    host, out = make_host(tmp_path)
    ok(call(host, out, "model.open", {"path": str(make_pkg("detection"))}))
    ok(call(host, out, "stream.start", {"kind": "video", "path": str(video), "every": 3}))
    assert wait_status(out, {"ended", "error"})["count"] == 10


def test_rtsp_drop_reconnects_without_leaking_the_address(tmp_path: Path, make_pkg: Any, capsys: pytest.CaptureFixture[str]) -> None:
    pytest.importorskip("cv2")
    camera_url = "rtsp://admin:S3cretPass@127.0.0.1:9/stream"  # test value, not a real camera
    host, out = make_host(tmp_path)
    ok(call(host, out, "model.open", {"path": str(make_pkg("detection"))}))
    ok(call(host, out, "stream.start", {"kind": "rtsp", "url": camera_url}))
    st = wait_status(out, {"reconnecting", "error"}, timeout=60)
    assert st["state"] == "reconnecting" and st["retry_in_s"] == 1
    t0 = time.time()
    ok(call(host, out, "stream.stop"))
    assert time.time() - t0 < 15  # stop does not wait for the backoff
    assert wait_status(out, {"stopped"})
    assert "S3cretPass" not in out.getvalue() and "S3cretPass" not in capsys.readouterr().err


def test_camera_drops_mid_stream_then_recovers(tmp_path: Path, make_pkg: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    """BT-06.02.19: frames stop, the camera is gone for two tries, then it is back and frames continue."""
    cv2 = pytest.importorskip("cv2")
    from biotensor_runtime import sources

    monkeypatch.setattr(sources, "BACKOFF", (0.05, 0.05, 0.05, 0.05, 0.05, 0.05))
    red = np.zeros((48, 64, 3), np.uint8)
    red[:, :, 2] = 220  # BGR red
    opens = itertools.count()

    class Camera:
        """Open 0: three frames then the signal is lost · opens 1-2: unplugged · open 3+: back."""

        def __init__(self, *_a: Any, **_k: Any) -> None:
            self.k = next(opens)
            self.left = 3 if self.k == 0 else 10_000

        def isOpened(self) -> bool:  # noqa: N802 - OpenCV name
            return self.k not in (1, 2)

        def read(self) -> tuple[bool, Any]:
            if self.left <= 0:
                return False, None
            self.left -= 1
            time.sleep(0.01)
            return True, red.copy()

        def release(self) -> None:
            return None

    monkeypatch.setattr(cv2, "VideoCapture", Camera)
    host, out = make_host(tmp_path)
    ok(call(host, out, "model.open", {"path": str(make_pkg("detection"))}))
    ok(call(host, out, "stream.start", {"kind": "webcam", "index": 0}))
    end = time.time() + 30
    while time.time() < end and sum(m.get("method") == "stream.frame" for m in out.messages()) < 8:
        time.sleep(0.02)
    ok(call(host, out, "stream.stop"))
    assert wait_status(out, {"stopped"})
    events = [m for m in out.messages() if m.get("method") in ("stream.status", "stream.frame")]
    states = [m["params"]["state"] for m in events if m["method"] == "stream.status"]
    frames = [m["params"] for m in events if m["method"] == "stream.frame"]
    assert states[0] == "running" and states[-1] == "stopped"
    assert "error" not in states
    assert states.count("reconnecting") >= 3  # drop + two failed opens
    first_drop = next(i for i, m in enumerate(events) if m["method"] == "stream.status" and m["params"]["state"] == "reconnecting")
    assert sum(m["method"] == "stream.frame" for m in events[:first_drop]) == 3
    back = [i for i, s in enumerate(states) if s == "running"]
    assert len(back) >= 2  # "running" again once frames flow after the drop
    assert len(frames) >= 8 and [f["count"] for f in frames] == list(range(1, len(frames) + 1))
    assert all(f["result"]["results"] for f in frames)  # inference kept working after reconnect
    assert all(f["result"]["image_name"].startswith("camera#") for f in frames)  # label, never the source


def test_silent_network_camera_is_detected_and_reconnected(tmp_path: Path, make_pkg: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    """BT-06.02.19 with real OpenCV/FFmpeg: a local MJPEG 'camera' sends 3 frames then goes silent without
    closing the socket (cable pulled). The read timeout must notice, reconnect, and frames must flow again."""
    import socket
    import threading

    cv2 = pytest.importorskip("cv2")
    from biotensor_runtime import sources

    monkeypatch.setattr(sources, "READ_TIMEOUT_MS", 1500)
    monkeypatch.setattr(sources, "BACKOFF", (0.1, 0.1, 0.1, 0.1, 0.1, 0.1))
    bgr = np.zeros((48, 64, 3), np.uint8)
    bgr[:, :, 2] = 220
    jpg = cv2.imencode(".jpg", bgr)[1].tobytes()
    part = b"--f\r\nContent-Type: image/jpeg\r\nContent-Length: %d\r\n\r\n" % len(jpg) + jpg + b"\r\n"
    srv = socket.socket()
    srv.bind(("127.0.0.1", 0))
    srv.listen(5)
    done = threading.Event()
    conns = itertools.count()

    def handle(c: socket.socket, k: int) -> None:
        with c:
            try:
                c.recv(4096)
                c.sendall(b"HTTP/1.0 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=f\r\n\r\n")
                for _ in range(3 if k == 0 else 10_000):
                    if done.is_set():
                        return
                    c.sendall(part)
                    time.sleep(0.05)
                done.wait(60)  # first connection: silent, socket stays open
            except OSError:
                return

    def serve() -> None:
        srv.settimeout(0.2)
        while not done.is_set():
            try:
                c, _ = srv.accept()
            except OSError:
                continue
            threading.Thread(target=handle, args=(c, next(conns)), daemon=True).start()

    threading.Thread(target=serve, daemon=True).start()
    host, out = make_host(tmp_path)
    try:
        ok(call(host, out, "model.open", {"path": str(make_pkg("detection"))}))
        ok(call(host, out, "stream.start", {"kind": "rtsp", "url": f"http://127.0.0.1:{srv.getsockname()[1]}/cam.mjpg"}))
        end = time.time() + 60
        while time.time() < end and sum(m.get("method") == "stream.frame" for m in out.messages()) < 8:
            time.sleep(0.05)
        ok(call(host, out, "stream.stop"))
        assert wait_status(out, {"stopped"})
    finally:
        done.set()
        srv.close()
    events = [m for m in out.messages() if m.get("method") in ("stream.status", "stream.frame")]
    states = [m["params"]["state"] for m in events if m["method"] == "stream.status"]
    assert "error" not in states and "reconnecting" in states
    drop = next(i for i, m in enumerate(events) if m["method"] == "stream.status" and m["params"]["state"] == "reconnecting")
    assert sum(m["method"] == "stream.frame" for m in events[:drop]) == 3
    assert sum(m["method"] == "stream.frame" for m in events[drop:]) >= 5  # frames again after reconnecting


def test_stream_requests_are_checked(tmp_path: Path, make_pkg: Any) -> None:
    host, out = make_host(tmp_path)
    assert err(call(host, out, "stream.start", {"kind": "folder", "path": str(tmp_path)})) == "BT-RUN-0304"
    ok(call(host, out, "model.open", {"path": str(make_pkg("detection"))}))
    assert err(call(host, out, "stream.start", {"kind": "rtsp", "url": "file:///etc/passwd"})) == "BT-RUN-0306"
    assert err(call(host, out, "stream.start", {"kind": "webcam", "index": 99})) == "BT-RUN-0306"
    assert err(call(host, out, "stream.start", {"kind": "shell"})) == "BT-RUN-0306"


def test_missing_webcam_reports_reconnecting_then_stops(tmp_path: Path, make_pkg: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    cv2 = pytest.importorskip("cv2")

    class Closed:
        def isOpened(self) -> bool:  # noqa: N802 - OpenCV name
            return False

        def release(self) -> None:
            return None

    monkeypatch.setattr(cv2, "VideoCapture", lambda *a, **k: Closed())
    host, out = make_host(tmp_path)
    ok(call(host, out, "model.open", {"path": str(make_pkg("classification"))}))
    ok(call(host, out, "stream.start", {"kind": "webcam", "index": 0}))
    assert wait_status(out, {"reconnecting"})
    ok(call(host, out, "stream.stop"))
    assert ok(call(host, out, "camera.list"))["cameras"] == []


# ---------------------------------------------------------------- GPU pack


def test_gpu_pack_not_used_until_verified(tmp_path: Path) -> None:
    home = tmp_path / "gpu"
    (home / "gpu-pack").mkdir(parents=True)
    assert gpu_pack.read_marker(home) is None
    (home / "gpu-pack" / gpu_pack.MARKER).write_text(json.dumps({"verified": False}))
    assert gpu_pack.read_marker(home) is None
    (home / "gpu-pack" / gpu_pack.MARKER).write_text(json.dumps({"verified": True, "onnxruntime": "1.0"}))
    assert gpu_pack.read_marker(home)["onnxruntime"] == "1.0"
    assert gpu_pack.activate(home) is False  # onnxruntime is already imported in this process: never mix builds


def test_gpu_pack_install_failures_leave_nothing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(gpu_pack, "nvidia_driver_present", lambda: True)
    uv = tmp_path / "uv.exe"
    uv.write_bytes(b"")
    home = tmp_path / "home"

    def offline(args: list[str], **_: Any) -> subprocess.CompletedProcess[str]:
        return subprocess.CompletedProcess(args, 2, "", "network unreachable")

    inst = gpu_pack.GpuPackInstaller(home, uv=uv, run=offline)
    with pytest.raises(Exception, match="could not be downloaded"):
        inst.install("1.32.0", lambda *_: None)
    assert sorted(p.name for p in home.iterdir()) == []

    def cuda_fails(args: list[str], **_: Any) -> subprocess.CompletedProcess[str]:
        if "-c" in args:
            return subprocess.CompletedProcess(args, 0, json.dumps({"version": "1.32.0", "provider": "CPUExecutionProvider"}), "")
        return subprocess.CompletedProcess(args, 0, "", "")

    with pytest.raises(Exception, match="CUDA could not start"):
        gpu_pack.GpuPackInstaller(home, uv=uv, run=cuda_fails).install("1.32.0", lambda *_: None)
    assert not (home / "gpu-pack").exists()

    small = gpu_pack.GpuPackInstaller(home, uv=uv, run=cuda_fails, disk_free=lambda _: 10)
    with pytest.raises(Exception, match="disk space"):
        small.install("1.32.0", lambda *_: None)


def test_gpu_pack_install_success_swaps_in(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(gpu_pack, "nvidia_driver_present", lambda: True)
    uv = tmp_path / "uv.exe"
    uv.write_bytes(b"")
    calls: list[list[str]] = []

    def fake(args: list[str], **_: Any) -> subprocess.CompletedProcess[str]:
        calls.append(args)
        if "-c" in args:
            return subprocess.CompletedProcess(args, 0, json.dumps({"version": "1.32.0", "provider": "CUDAExecutionProvider"}), "")
        return subprocess.CompletedProcess(args, 0, "", "")

    home = tmp_path / "home"
    stages: list[str] = []
    r = gpu_pack.GpuPackInstaller(home, uv=uv, run=fake).install("1.32.0", lambda s, _p: stages.append(s))
    assert r == {"installed": True, "version": "1.32.0", "tensorrt": False, "restart_required": True}
    assert gpu_pack.read_marker(home)["onnxruntime"] == "1.32.0"
    assert stages[-1] == "done"
    assert "--no-deps" in calls[0] and "onnxruntime-gpu==1.32.0" in calls[0]
    assert sorted(p.name for p in home.iterdir()) == ["gpu-pack"]  # temp folders and cache removed
    assert gpu_pack.GpuPackInstaller(home, uv=uv).remove()["installed"] is False
    assert not (home / "gpu-pack").exists()


@pytest.mark.parametrize("trt_starts", [True, False])
def test_gpu_pack_tensorrt_libraries(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, trt_starts: bool) -> None:
    """BT-05.01.03: TensorRT libs come from NVIDIA's index (pinned, no deps); kept only when the TensorRT EP starts."""
    monkeypatch.setattr(gpu_pack, "nvidia_driver_present", lambda: True)
    uv = tmp_path / "uv.exe"
    uv.write_bytes(b"")
    calls: list[list[str]] = []

    def fake(args: list[str], **_: Any) -> subprocess.CompletedProcess[str]:
        calls.append(args)
        if "-c" in args:
            trt = "TensorrtExecutionProvider" in args[-1].split("providers=")[-1].split("]")[0].split(",")[0]
            provider = ("TensorrtExecutionProvider" if trt_starts else "CUDAExecutionProvider") if trt else "CUDAExecutionProvider"
            return subprocess.CompletedProcess(args, 0, json.dumps({"version": "1.32.0", "provider": provider}), "")
        if gpu_pack.TENSORRT_LIBS in args:
            target = Path(args[args.index("--target") + 1]) / gpu_pack.TENSORRT_DIR
            target.mkdir(parents=True)
            (target / "nvinfer_10.dll").write_bytes(b"x")
        return subprocess.CompletedProcess(args, 0, "", "")

    home = tmp_path / "home"
    r = gpu_pack.GpuPackInstaller(home, uv=uv, run=fake).install("1.32.0", lambda *_: None)
    trt_call = next(c for c in calls if gpu_pack.TENSORRT_LIBS in c)
    assert "--no-deps" in trt_call and trt_call[trt_call.index("--index-url") + 1] == gpu_pack.NVIDIA_INDEX
    assert r["tensorrt"] is trt_starts and gpu_pack.read_marker(home)["tensorrt"] is trt_starts
    assert (home / "gpu-pack" / gpu_pack.TENSORRT_DIR).is_dir() is trt_starts
    assert sorted(p.name for p in home.iterdir()) == ["gpu-pack"]


def test_gpu_pack_without_tensorrt_download(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """NVIDIA's index unreachable: the pack is still installed with CUDA only."""
    monkeypatch.setattr(gpu_pack, "nvidia_driver_present", lambda: True)
    uv = tmp_path / "uv.exe"
    uv.write_bytes(b"")

    def fake(args: list[str], **_: Any) -> subprocess.CompletedProcess[str]:
        if "-c" in args:
            return subprocess.CompletedProcess(args, 0, json.dumps({"version": "1.32.0", "provider": "CUDAExecutionProvider"}), "")
        return subprocess.CompletedProcess(args, 2 if gpu_pack.TENSORRT_LIBS in args else 0, "", "")

    r = gpu_pack.GpuPackInstaller(tmp_path / "home", uv=uv, run=fake).install("1.32.0", lambda *_: None)
    assert r["installed"] is True and r["tensorrt"] is False


def test_gpu_pack_needs_driver(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(gpu_pack, "nvidia_driver_present", lambda: False)
    uv = tmp_path / "uv.exe"
    uv.write_bytes(b"")
    with pytest.raises(Exception, match="No NVIDIA driver"):
        gpu_pack.GpuPackInstaller(tmp_path, uv=uv).install("1.32.0", lambda *_: None)


def test_gpu_methods_without_pack_support(tmp_path: Path) -> None:
    host, out = make_host(tmp_path)
    st = ok(call(host, out, "gpu.status"))
    assert st["installed"] is False and st["can_install"] is False
    assert err(call(host, out, "gpu.install")) == "BT-RUN-0306"


# ---------------------------------------------------------------- process


def test_host_process_speaks_json_rpc(tmp_path: Path, make_pkg: Any) -> None:
    """The real entry point in its own process, as the desktop app starts it."""
    proc = subprocess.Popen(
        [sys.executable, "-m", "biotensor_runtime.player_host", "--data-dir", str(tmp_path / "d")],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        cwd=str(Path(__file__).resolve().parents[1]),
        env={**__import__("os").environ, "PYTHONPATH": str(Path(__file__).resolve().parents[1] / "src")},
    )
    assert proc.stdin and proc.stdout
    ready = json.loads(proc.stdout.readline())
    assert ready["method"] == "ready"
    pkg = make_pkg("classification")
    pic = save(tmp_path, "ภาพ ทดสอบ.png", (10, 10, 230))  # Thai name and a space
    for i, (m, p) in enumerate([("model.open", {"path": str(pkg)}), ("infer.image", {"path": str(pic)})]):
        proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": i, "method": m, "params": p}) + "\n")
        proc.stdin.flush()
        reply = json.loads(proc.stdout.readline())
        assert reply["id"] == i and "result" in reply, reply
    assert reply["result"]["result"]["results"][0]["class_name"] == "blue"
    assert reply["result"]["result"]["image_name"] == "ภาพ ทดสอบ.png"
    proc.stdin.close()
    assert proc.wait(timeout=30) == 0


def test_main_rejects_unknown_args() -> None:
    with pytest.raises(SystemExit):
        main(["--nope"])
