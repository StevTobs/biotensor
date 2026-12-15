"""Vision Runtime Pro REST API (BT-05.01.19) and the package's REST example (BT-05.01.16) against a real server."""

from __future__ import annotations

import io
import json
import shutil
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

import pytest

fastapi = pytest.importorskip("fastapi")
from conftest import picture  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from test_runtime import PRO, FakeLicensing  # noqa: E402

from biotensor_runtime.api import create_app  # noqa: E402
from biotensor_runtime.errors import RuntimeFailure  # noqa: E402
from biotensor_runtime.service import ModelService  # noqa: E402

KEY = "k" * 24
REPO = Path(__file__).resolve().parents[3]
REST_EXAMPLE = REPO / "03-VISION-FORGE/engine/biotensor_engine/export/examples/rest_client.py"


def png(color: tuple[int, int, int]) -> bytes:
    buf = io.BytesIO()
    picture(color).save(buf, "PNG")
    return buf.getvalue()


@pytest.fixture
def setup(make_pkg: Any, tmp_path: Path) -> Any:
    models = tmp_path / "models"
    models.mkdir()
    shutil.copy(make_pkg("detection"), models / "det.btpkg")
    shutil.copy(make_pkg("classification"), models / "cls.btpkg")
    svc = ModelService(FakeLicensing(PRO), device="cpu")
    app = create_app(svc, models_dir=models, data_dir=tmp_path / "data", api_key=KEY)
    yield TestClient(app), svc, models, tmp_path
    app.state.streams.stop_all()
    svc.close()


H = {"Authorization": f"Bearer {KEY}"}


def test_api_needs_pro(tmp_path: Path) -> None:
    from bt_license_client.client import RUNTIME_FREE_ENTITLEMENTS

    with pytest.raises(RuntimeFailure) as e:
        create_app(ModelService(FakeLicensing(RUNTIME_FREE_ENTITLEMENTS)), models_dir=tmp_path, data_dir=tmp_path)
    assert e.value.code == "BT-RUN-0204"


def test_api_key_required(setup: Any) -> None:
    client, *_ = setup
    assert client.get("/v1/health").status_code == 401
    assert client.get("/v1/health", headers={"Authorization": "Bearer wrong"}).status_code == 401
    r = client.get("/v1/health", headers=H)
    assert r.status_code == 200 and r.json()["edition"] == "pro"
    assert client.get("/docs").status_code in (401, 404)


def test_load_infer_unload(setup: Any) -> None:
    client, svc, *_ = setup
    r = client.post("/v1/models", headers=H, json={"path": "det.btpkg", "model_id": "det"})
    assert r.status_code == 200, r.text
    assert client.post("/v1/models", headers=H, json={"path": "cls.btpkg", "model_id": "cls"}).status_code == 200
    assert {m["model_id"] for m in client.get("/v1/models", headers=H).json()["models"]} == {"det", "cls"}
    r = client.post("/v1/infer/det", headers={**H, "Content-Type": "image/png"}, content=png((255, 0, 0)))
    body = r.json()
    assert r.status_code == 200 and body["results"][0]["class_name"] == "red" and body["image"] == {"w": 100, "h": 80}
    assert body["model_id"] == "det" and body["model_version"] == "1.0.0"
    r = client.post("/v1/infer/cls", headers=H, files={"file": ("g.png", png((0, 255, 0)), "image/png")})
    assert r.json()["results"][0]["class_name"] == "green"
    assert client.post("/v1/infer/det?threshold=0.2", headers=H, content=png((0, 0, 0))).json()["results"]
    assert client.delete("/v1/models/det", headers=H).status_code == 200
    assert client.post("/v1/infer/det", headers=H, content=png((0, 0, 0))).status_code == 404


def test_bad_requests(setup: Any) -> None:
    client, svc, models, tmp = setup
    client.post("/v1/models", headers=H, json={"path": "det.btpkg", "model_id": "det"})
    for path in ["../outside.btpkg", str(tmp / "data" / "x.btpkg"), "det.onnx"]:
        r = client.post("/v1/models", headers=H, json={"path": path})
        assert r.status_code == 403, path
    assert client.post("/v1/models", headers=H, json={"path": "det.btpkg", "model_id": "det"}).status_code == 409
    assert client.post("/v1/models", headers=H, content=b"{not json").status_code == 400
    r = client.post("/v1/infer/det", headers=H, content=b"not a picture")
    assert r.status_code == 400 and r.json()["error"]["code"] == "BT-RUN-0302"
    assert client.post("/v1/infer/det", headers=H, content=b"").status_code == 400
    assert client.post("/v1/infer/det?threshold=3", headers=H, content=png((0, 0, 0))).status_code == 400
    big = b"\0" * (20 * 1024 * 1024 + 1)
    assert client.post("/v1/infer/det", headers=H, content=big).status_code == 413
    assert str(tmp) not in client.post("/v1/models", headers=H, json={"path": "nothing.btpkg"}).text


def test_streams_need_automation_and_write_results(setup: Any) -> None:
    client, svc, models, tmp = setup
    client.post("/v1/models", headers=H, json={"path": "det.btpkg", "model_id": "det"})
    pics = tmp / "pics"
    pics.mkdir()
    for i in range(3):
        picture((255, 0, 0)).save(pics / f"{i}.png")
    r = client.post("/v1/streams", headers=H, json={"model_id": "det", "source": str(pics)})
    assert r.status_code == 200, r.text
    sid = r.json()["stream_id"]
    for _ in range(100):
        st = {s["stream_id"]: s for s in client.get("/v1/streams", headers=H).json()["streams"]}[sid]
        if st["state"] != "running":
            break
        time.sleep(0.05)
    assert st["state"] == "finished" and st["frames"] == 3
    lines = (tmp / "data" / "streams" / f"{sid}.jsonl").read_text(encoding="utf-8").splitlines()
    assert len(lines) == 3 and json.loads(lines[0])["results"][0]["class_name"] == "red"
    bad = client.post("/v1/streams", headers=H, json={"model_id": "det", "source": str(tmp / "missing")}).json()
    for _ in range(100):
        st = {s["stream_id"]: s for s in client.get("/v1/streams", headers=H).json()["streams"]}[bad["stream_id"]]
        if st["state"] != "running":
            break
        time.sleep(0.05)
    assert st["state"] == "failed" and st["error"]["code"] == "BT-RUN-0303"
    no_auto = {**PRO, "runtime.automation.enabled": False}
    svc.licensing._ents = no_auto  # type: ignore[attr-defined]
    assert client.post("/v1/streams", headers=H, json={"model_id": "det", "source": str(pics)}).status_code == 403


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def test_rest_example_against_running_server(setup: Any) -> None:
    """The REST example shipped in every package (BT-05.01.16), run as a separate process against uvicorn."""
    import uvicorn

    client, svc, models, tmp = setup
    if not REST_EXAMPLE.is_file():
        pytest.skip("Vision Forge engine examples not in this checkout")
    svc.load(models / "det.btpkg", model_id="det")
    port = _free_port()
    server = uvicorn.Server(uvicorn.Config(client.app, host="127.0.0.1", port=port, log_level="error"))
    t = threading.Thread(target=server.run, daemon=True)
    t.start()
    for _ in range(100):
        if server.started:
            break
        time.sleep(0.05)
    pic = tmp / "red.png"
    picture((255, 0, 0)).save(pic)
    try:
        env = {"BIOTENSOR_API_KEY": KEY, "SYSTEMROOT": __import__("os").environ.get("SYSTEMROOT", "")}
        r = subprocess.run(
            [sys.executable, "-I", str(REST_EXAMPLE), str(pic), "--url", f"http://127.0.0.1:{port}"],
            capture_output=True,
            text=True,
            timeout=60,
            env=env,
        )
        assert r.returncode == 0, r.stderr
        out = [json.loads(x) for x in r.stdout.splitlines()]
        assert out[0]["health"]["status"] == "ok"
        assert out[1]["results"][0]["class_name"] == "red"
        r = subprocess.run(
            [sys.executable, "-I", str(REST_EXAMPLE), str(pic), "--url", f"http://127.0.0.1:{port}"],
            capture_output=True,
            text=True,
            timeout=60,
            env={"SYSTEMROOT": env["SYSTEMROOT"]},
        )
        assert r.returncode != 0 and "401" in r.stderr  # without the key
    finally:
        server.should_exit = True
        t.join(timeout=10)
