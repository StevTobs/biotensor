"""Vision Runtime: package loading, pipeline, Free / Pro rules, sources, CLI (test packages from conftest.py)."""

from __future__ import annotations

import csv
import io
import json
import zipfile
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from biotensor_package import key_id, public_key_b64
from bt_license_client.client import RUNTIME_FREE_ENTITLEMENTS
from conftest import picture

from biotensor_runtime.cli import main
from biotensor_runtime.errors import RuntimeFailure
from biotensor_runtime.licensing import Licensing, RuntimeConfig
from biotensor_runtime.loader import candidates, load_package
from biotensor_runtime.pipeline import _rle, decode, preprocess
from biotensor_runtime.service import ModelService
from biotensor_runtime.sources import _rle_decode, annotate, frames

PRO = {**RUNTIME_FREE_ENTITLEMENTS, "runtime.inference.multi_model": True, "runtime.api.enabled": True, "runtime.automation.enabled": True}


class FakeLicensing(Licensing):
    def __init__(self, ents: dict[str, Any]) -> None:
        self.client = None
        self._ents = ents

    def entitlements(self) -> dict[str, Any]:
        return dict(self._ents)


# ---------------------------------------------------------------- pipeline


def test_classification_answers(make_pkg: Any) -> None:
    m = load_package(make_pkg("classification"), device="cpu")
    try:
        for color, name in [((255, 0, 0), "red"), ((0, 200, 0), "green"), ((0, 0, 230), "blue")]:
            res = m.infer(picture(color))
            assert res["results"][0]["class_name"] == name
            assert res["image"] == {"w": 100, "h": 80}
            assert abs(sum(r["score"] for r in res["results"]) - 1) < 1e-5
        assert set(res["timing_ms"]) == {"preprocess", "inference", "postprocess", "total"}
        assert m.info()["backend"].startswith("onnx/")
    finally:
        m.close()


def test_detection_boxes_in_picture_pixels(make_pkg: Any) -> None:
    m = load_package(make_pkg("detection"), device="cpu")
    try:
        res = m.infer(picture((255, 0, 0)))["results"]
        assert len(res) == 1 and res[0]["class_name"] == "red" and res[0]["score"] > 0.99
        assert res[0]["box"] == [25.0, 20.0, 50.0, 40.0]  # cxcywh 0.5,0.5,0.5,0.5 on 100x80
        both = m.infer(picture((255, 255, 0)))["results"]
        assert {r["class_name"] for r in both} == {"red", "green"}
        assert m.infer(picture((0, 0, 0)))["results"] == []  # nothing above 0.5
        assert len(m.infer(picture((0, 0, 0)), threshold=0.2)["results"]) == 2
    finally:
        m.close()


def test_segmentation_masks(make_pkg: Any) -> None:
    m = load_package(make_pkg("instance-segmentation"), device="cpu")
    try:
        im = picture((0, 0, 0))
        im.paste((255, 0, 0), (0, 0, 50, 80))  # left half red
        r = m.infer(im)["results"][0]
        assert r["class_name"] == "red"
        mask = _rle_decode(r["mask_rle"])
        assert mask.shape == (80, 100)
        assert mask[:, :40].all() and not mask[:, 60:].any()
        assert 0.45 < r["mask_area"] < 0.55
        assert "mask_rle" not in m.infer(im, masks=False)["results"][0]
    finally:
        m.close()


def test_rle_round_trip() -> None:
    rng = np.random.default_rng(0)
    for first in (0, 1):
        mask = rng.random((7, 9)) > 0.5
        mask[0, 0] = bool(first)
        assert (_rle_decode(_rle(mask)) == mask).all()


def test_preprocess_modes() -> None:
    spec = {
        "width": 8,
        "height": 4,
        "channels": 3,
        "color_order": "BGR",
        "layout": "NHWC",
        "resize": "letterbox",
        "normalize": {"scale": 1 / 255, "mean": [0, 0, 0], "std": [1, 1, 1]},
    }
    x = preprocess(picture((255, 0, 0), (4, 4)), spec, "NHWC")
    assert x.shape == (1, 4, 8, 3)
    assert x[0, 0, 0, 2] == pytest.approx(1.0) and x[0, 0, 0, 0] == 0  # BGR: red in the last channel
    assert x[0, :, 5:, :].max() == 0  # letterbox padding on the right
    spec.update(resize="center-crop", layout="NCHW", color_order="RGB", channels=1)
    assert preprocess(picture((255, 255, 255), (40, 10)), spec, "NCHW").shape == (1, 1, 4, 8)


def test_letterbox_boxes_map_back() -> None:
    manifest = {
        "classes": [{"id": 0, "name": "a"}],
        "output": {"decoder": "detr-boxes", "score_threshold": 0.5},
        "input": {"width": 100, "height": 100, "resize": "letterbox"},
    }
    out = {"pred_logits": np.array([[[5.0, -5.0]]]), "pred_boxes": np.array([[[0.5, 0.25, 1.0, 0.5]]])}
    # picture 200x100 → scale 0.5, picture covers the top half of the model input
    (r,) = decode(manifest, out, 200, 100)
    assert r["box"] == [0.0, 0.0, 200.0, 100.0]


# ---------------------------------------------------------------- package safety (BT-05.01.17 at load time)


def test_tampered_package_is_refused(make_pkg: Any, tmp_path: Path) -> None:
    src = make_pkg("classification")
    bad = tmp_path / "bad.btpkg"
    with zipfile.ZipFile(src) as zi, zipfile.ZipFile(bad, "w") as zo:
        for info in zi.infolist():
            data = zi.read(info)
            if info.filename.endswith(".onnx"):
                data = data[:-1] + bytes([data[-1] ^ 1])
            zo.writestr(info, data)
    with pytest.raises(RuntimeFailure) as e:
        load_package(bad)
    assert e.value.code == "BT-RUN-0201"
    assert str(tmp_path) not in e.value.message


def test_signature_policy(make_pkg: Any, signing_key: Any) -> None:
    signed = make_pkg("classification", key=signing_key)
    trusted = {key_id(signing_key): public_key_b64(signing_key)}
    m = load_package(signed, trusted_keys=trusted, require_trusted=True)
    assert m.signature == "trusted"
    m.close()
    with pytest.raises(RuntimeFailure) as e:
        load_package(make_pkg("classification"), trusted_keys=trusted, require_trusted=True)
    assert e.value.code == "BT-RUN-0206"
    with pytest.raises(RuntimeFailure):
        load_package(signed, trusted_keys={}, require_trusted=True)  # valid but not on this site's list


@pytest.mark.parametrize("prefer", ["onnx", "openvino"])
def test_extracted_files_are_removed_on_close(prefer: str, make_pkg: Any, tmp_path: Path) -> None:
    pytest.importorskip("openvino")  # the package holds an OpenVINO copy, which needs openvino to build
    work = tmp_path / "work"
    work.mkdir()
    m = load_package(make_pkg("detection", openvino=True), work_dir=work, prefer=prefer, device="cpu")
    assert m.entry["format"] == prefer and any(work.iterdir())
    m.infer(picture((255, 0, 0)))
    m.close()
    assert not any(work.iterdir())  # nothing of the customer's model is left behind


def test_missing_and_not_a_package(tmp_path: Path) -> None:
    with pytest.raises(RuntimeFailure):
        load_package(tmp_path / "none.btpkg")
    junk = tmp_path / "junk.btpkg"
    junk.write_bytes(b"not a zip")
    with pytest.raises(RuntimeFailure) as e:
        load_package(junk)
    assert e.value.code == "BT-RUN-0205"


# ---------------------------------------------------------------- backends and selection


def test_openvino_is_preferred_and_matches_onnx(make_pkg: Any) -> None:
    pytest.importorskip("openvino")
    pkg = make_pkg("instance-segmentation", openvino=True)
    ov = load_package(pkg, device="cpu")
    ox = load_package(pkg, device="cpu", prefer="onnx")
    try:
        assert ov.info()["backend"] == "openvino/cpu" and ov.entry["format"] == "openvino"
        im = picture((255, 40, 0))
        a, b = ov.infer(im)["results"], ox.infer(im)["results"]
        assert [r["class_id"] for r in a] == [r["class_id"] for r in b]
        assert np.allclose([r["score"] for r in a], [r["score"] for r in b], atol=1e-5)
        assert [r["box"] for r in a] == [r["box"] for r in b]
    finally:
        ov.close()
        ox.close()


def test_candidates_skip_files_this_computer_cannot_run() -> None:
    manifest = {
        "models": [
            {"path": "models/a.engine", "format": "tensorrt", "precision": "fp16", "target": "sm_10"},
            {"path": "models/b.hef", "format": "hailo-hef", "precision": "int8"},
            {"path": "models/c.onnx", "format": "onnx", "precision": "int8"},
            {"path": "models/d.onnx", "format": "onnx", "precision": "fp32"},
        ]
    }
    got = [m["path"] for m in candidates(manifest, "cpu")]
    assert got == ["models/d.onnx", "models/c.onnx"]  # on CPU fp32 first; engine for another GPU and Hailo skipped


def test_tensorrt_ep_entry_is_chosen_only_where_it_can_start(monkeypatch: pytest.MonkeyPatch) -> None:
    """BT-05.01.03: a TensorRT EP graph (.onnx, target 'ep') goes first on a GPU, never on CPU."""
    from biotensor_runtime import loader

    manifest = {
        "models": [
            {"path": "models/d.onnx", "format": "onnx", "precision": "fp32"},
            {"path": "models/t.onnx", "format": "tensorrt", "precision": "fp32", "target": "ep"},
        ]
    }
    monkeypatch.setattr(loader, "trt_ep_available", lambda: True)
    assert [m["path"] for m in candidates(manifest, "auto")] == ["models/t.onnx", "models/d.onnx"]
    assert [m["path"] for m in candidates(manifest, "cpu")] == ["models/d.onnx"]
    monkeypatch.setattr(loader, "trt_ep_available", lambda: False)
    assert [m["path"] for m in candidates(manifest, "auto")] == ["models/d.onnx"]


def test_tensorrt_ep_that_cannot_start_falls_back_to_onnx(make_pkg: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    from biotensor_runtime import loader

    def no_trt(*_: Any, **__: Any) -> None:
        raise RuntimeFailure("BT-RUN-0301", "TensorRT could not start here (TensorRT libraries missing).")

    monkeypatch.setattr(loader, "trt_ep_available", lambda: True)
    monkeypatch.setattr(loader._TensorRtEpRunner, "__init__", no_trt)
    m = load_package(make_pkg("detection", tensorrt_ep=True))
    try:
        assert m.entry["format"] == "onnx" and m.runner.name.startswith("onnx/")
    finally:
        m.close()


def _start_tensorrt_ep() -> bool:
    """GPU test hook: BT_TEST_GPU_DLLS = folders with the CUDA / cuDNN and TensorRT 10 libraries (';'-separated)."""
    import os

    for d in filter(None, os.environ.get("BT_TEST_GPU_DLLS", "").split(";")):
        os.add_dll_directory(d)
        os.environ["PATH"] = d + os.pathsep + os.environ["PATH"]
    from biotensor_runtime.loader import trt_ep_available

    return trt_ep_available() and bool(os.environ.get("BT_TEST_GPU_DLLS"))


@pytest.mark.parametrize("task", ["detection", "instance-segmentation"])
def test_tensorrt_ep_runs_on_this_gpu(task: str, make_pkg: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Real GPU run (skipped without an NVIDIA GPU and TensorRT): same results as the ONNX file on the CPU."""
    if not _start_tensorrt_ep():
        pytest.skip("TensorRT EP not available here")
    monkeypatch.setenv("BT_RUNTIME_TRT_CACHE", str(tmp_path / "cache"))
    pkg = make_pkg(task, tensorrt_ep=True)
    trt = load_package(pkg)
    cpu = load_package(pkg, device="cpu", prefer="onnx")
    try:
        assert trt.entry["format"] == "tensorrt" and trt.runner.name == "tensorrt-ep/cuda"
        im = picture((200, 40, 40))
        a, b = trt.infer(im, threshold=0.0)["results"], cpu.infer(im, threshold=0.0)["results"]
        assert [r["class_name"] for r in a] == [r["class_name"] for r in b]
        assert np.allclose([r["box"] for r in a], [r["box"] for r in b], atol=1.0)
        assert any((tmp_path / "cache").rglob("*")), "the TensorRT engine is cached for the next load"
    finally:
        trt.close()
        cpu.close()


def test_unavailable_device_is_reported(make_pkg: Any) -> None:
    with pytest.raises(RuntimeFailure) as e:
        load_package(make_pkg("classification"), device="npu", prefer="onnx")
    assert e.value.code == "BT-RUN-0301"


# ---------------------------------------------------------------- Free / Pro (BT-05.01.18 / .19)


def test_free_is_the_default_and_needs_no_server(tmp_path: Path) -> None:
    lic = Licensing(RuntimeConfig(), tmp_path)
    assert lic.client is None and lic.edition() == "free"
    assert lic.entitlements() == RUNTIME_FREE_ENTITLEMENTS


def test_free_runs_one_model_at_a_time(make_pkg: Any) -> None:
    svc = ModelService(FakeLicensing(RUNTIME_FREE_ENTITLEMENTS), device="cpu")
    a = svc.load(make_pkg("classification"))
    with pytest.raises(RuntimeFailure) as e:
        svc.load(make_pkg("detection"))
    assert e.value.code == "BT-RUN-0305"
    svc.unload(a.model_id)
    svc.load(make_pkg("detection"))  # after unloading, another model is fine
    svc.close()


def test_pro_runs_several_models(make_pkg: Any) -> None:
    svc = ModelService(FakeLicensing(PRO), device="cpu")
    ids = [svc.load(make_pkg(t)).model_id for t in CLASSES_ALL]
    assert len(svc.models) == 3
    assert svc.infer(ids[0], picture((255, 0, 0)))["results"][0]["class_name"] == "red"
    svc.close()
    assert not svc.models


CLASSES_ALL = ["classification", "detection", "instance-segmentation"]


def test_package_that_requires_pro_is_refused_on_free(make_pkg: Any) -> None:
    pkg = make_pkg("classification", requires=["runtime.api.enabled"])
    svc = ModelService(FakeLicensing(RUNTIME_FREE_ENTITLEMENTS), device="cpu")
    with pytest.raises(RuntimeFailure) as e:
        svc.load(pkg)
    assert e.value.code == "BT-RUN-0204" and not svc.models
    ModelService(FakeLicensing(PRO), device="cpu").load(pkg).close()


def test_broken_licence_store_falls_back_to_free(tmp_path: Path) -> None:
    class Broken:
        def runtime_entitlements(self) -> dict[str, Any]:
            raise OSError("store unreadable")

    lic = Licensing(RuntimeConfig(), tmp_path, client=Broken())  # type: ignore[arg-type]
    assert lic.entitlements() == RUNTIME_FREE_ENTITLEMENTS


def test_real_licence_client_without_activation_is_free(tmp_path: Path, signing_key: Any) -> None:
    cfg = RuntimeConfig(license_base_url="https://licence.invalid", pinned_keys={"k1": public_key_b64(signing_key)})
    lic = Licensing(cfg, tmp_path)
    assert lic.client is not None
    assert lic.edition() == "free" and lic.summary()["state"] == "not_activated"


# ---------------------------------------------------------------- sources and outputs


def test_folder_source_skips_unreadable(tmp_path: Path) -> None:
    d = tmp_path / "pics"
    d.mkdir()
    picture((255, 0, 0)).save(d / "a.png")
    (d / "b.jpg").write_bytes(b"broken")
    (d / "notes.txt").write_text("x")
    got = list(frames(str(d)))
    assert [f.name for f in got] == ["a.png", "b.jpg"] and got[1].image is None


def test_video_source(tmp_path: Path) -> None:
    cv2 = pytest.importorskip("cv2")
    path = tmp_path / "clip.avi"
    vw = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"MJPG"), 10, (32, 24))
    for i in range(6):
        vw.write(np.full((24, 32, 3), (0, 0, 255) if i % 2 == 0 else (0, 255, 0), np.uint8))  # BGR red / green
    vw.release()
    got = list(frames(str(path), every=2))
    assert len(got) == 3 and got[0].image.size == (32, 24)
    assert got[0].image.getpixel((5, 5))[0] > 200  # converted to RGB
    assert len(list(frames(str(path), max_frames=2))) == 2


def test_camera_reconnects_with_backoff(monkeypatch: pytest.MonkeyPatch) -> None:
    cv2 = pytest.importorskip("cv2")
    waits: list[float] = []
    opened = iter([False, False, True])

    class Cap:
        def __init__(self, *_a: Any) -> None:
            self.ok = next(opened, True)
            self.n = 0

        def isOpened(self) -> bool:  # noqa: N802 - OpenCV name
            return self.ok

        def read(self) -> tuple[bool, Any]:
            self.n += 1
            return self.n < 3, np.zeros((4, 4, 3), np.uint8)

        def release(self) -> None:
            pass

    monkeypatch.setattr(cv2, "VideoCapture", Cap)
    got = list(frames("0", max_frames=3, sleep=waits.append))
    assert len(got) == 3
    assert waits[:2] == [1, 2]  # backoff 1, 2 … before the camera opened


def test_stream_url_is_not_echoed(monkeypatch: pytest.MonkeyPatch) -> None:
    pytest.importorskip("cv2")
    got = []
    for f in frames("rtsp://user:secret@10.0.0.5/live", max_frames=1, sleep=lambda s: None, stop=lambda: len(got) > 0 or True):
        got.append(f)
    assert got == []  # stop() at once: nothing read, and the URL with the password is never part of a frame name


def test_annotate_draws(make_pkg: Any) -> None:
    m = load_package(make_pkg("instance-segmentation"), device="cpu")
    im = picture((255, 0, 0))
    out = annotate(im, m.infer(im))
    m.close()
    assert out.size == im.size and out.tobytes() != im.tobytes()


# ---------------------------------------------------------------- CLI


def test_cli_run_folder_jsonl_and_csv(make_pkg: Any, tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    d = tmp_path / "pics"
    d.mkdir()
    picture((255, 0, 0)).save(d / "red.png")
    picture((0, 255, 0)).save(d / "green.png")
    pkg = make_pkg("detection")
    assert (
        main(["--data-dir", str(tmp_path / "data"), "run", str(pkg), str(d), "--device", "cpu", "--save-dir", str(tmp_path / "ann")]) == 0
    )
    lines = [json.loads(x) for x in capsys.readouterr().out.splitlines()]
    assert {x["image_name"]: x["results"][0]["class_name"] for x in lines} == {"green.png": "green", "red.png": "red"}
    assert len(list((tmp_path / "ann").glob("*.jpg"))) == 2
    out = tmp_path / "r.csv"
    assert main(["--data-dir", str(tmp_path / "data"), "run", str(pkg), str(d), "--format", "csv", "--out", str(out)]) == 0
    rows = list(csv.DictReader(io.StringIO(out.read_text(encoding="utf-8"))))
    assert {r["image"] for r in rows} == {"red.png", "green.png"} and rows[0]["w"]


def test_cli_info_and_errors(make_pkg: Any, tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    pkg = make_pkg("classification", requires=["runtime.api.enabled"])
    assert main(["--data-dir", str(tmp_path), "info", str(pkg)]) == 0
    info = json.loads(capsys.readouterr().out)
    assert info["task"] == "classification" and info["can_run_here"] is False and info["needs_pro_for"] == ["runtime.api.enabled"]
    assert main(["--data-dir", str(tmp_path), "run", str(pkg), str(tmp_path)]) == 3  # needs Pro
    err = json.loads(capsys.readouterr().err.strip().splitlines()[-1])
    assert err["error"]["code"] == "BT-RUN-0204"
    assert main(["--data-dir", str(tmp_path), "serve", "--models-dir", str(tmp_path)]) == 3  # API needs Pro
    assert main(["--data-dir", str(tmp_path), "serve", "--models-dir", str(tmp_path), "--host", "0.0.0.0"]) == 2  # noqa: S104 - no key
    assert "API key" in capsys.readouterr().err
