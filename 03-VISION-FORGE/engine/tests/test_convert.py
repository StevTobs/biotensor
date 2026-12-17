"""BT-05.01.02 / .07 / .09 / .10 / .11: convert a native export to ONNX (FP32 / FP16 / INT8), with the checks.

Fixture models (tests/fixtures) on CPU; pictures are random TEST DATA, not customer data. Toolchains that are not
installed (OpenVINO, TensorRT, TFLite, Hailo) are tested for their refusal here and converted in
test_convert_targets.py when present.
"""

from __future__ import annotations

import json
import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np
import onnx
import pytest
from conftest import TASKS
from PIL import Image

from biotensor_engine.errors import EngineError
from biotensor_engine.export import ExportRequest, export_native
from biotensor_engine.export.accuracy import AccuracyRequest
from biotensor_engine.export.backends import available_targets, get_backend
from biotensor_engine.export.convert import (
    CONVERTED_DIR,
    DESCRIPTOR_FILE,
    REPORT_FILE,
    ConvertOptions,
    ConvertRequest,
    convert,
    list_converted,
)
from biotensor_engine.models import ArchitectureRegistry


@pytest.fixture
def native(make_request: Callable[..., ExportRequest], registry: ArchitectureRegistry) -> Callable[[str], Path]:
    def make(task: str = "classification") -> Path:
        return export_native(make_request(task), registry).artifact_dir

    return make


def _pictures(root: Path, n: int, seed: int = 0) -> list[Path]:
    root.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(seed)
    out = []
    for i in range(n):
        p = root / f"p{seed}_{i}.png"
        Image.fromarray(rng.integers(0, 255, (40, 48, 3), dtype=np.uint8)).save(p)
        out.append(p)
    return out


def _labelled(root: Path, n: int = 12) -> AccuracyRequest:
    pics = _pictures(root / "test", n, seed=5)
    return AccuracyRequest(
        root, [{"path": str(p.relative_to(root)).replace("\\", "/"), "label": i % 3} for i, p in enumerate(pics)]
    )


def _checks(report: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {c["name"]: c for c in report["checks"]}


@pytest.mark.parametrize("task", TASKS)
def test_onnx_fp32_converts_and_matches(task: str, native: Callable[[str], Path], registry: ArchitectureRegistry) -> None:
    nd = native(task)
    res = convert(ConvertRequest(nd, "onnx", "fp32"), registry)
    assert res.report["status"] == "passed"
    checks = _checks(res.report)
    for name in (
        "compat.onnx_checker",
        "compat.standard_operators_only",
        "compat.opset",
        "compat.loads_on_cpu_runtime",
        "output_keys_match",
        "output_shapes_match",
        "outputs_finite",
        "native_weights_unchanged",
    ):
        assert checks[name]["passed"], (name, checks[name])
    assert all(c["passed"] for c in res.report["checks"])
    model_file = res.variant_dir / "model.onnx"
    m = onnx.load(str(model_file))
    assert m.opset_import[0].version == 17 and m.graph.input[0].name == "images"
    desc = json.loads((res.variant_dir / DESCRIPTOR_FILE).read_text(encoding="utf-8"))
    assert desc["target"] == "onnx" and desc["precision"] == "fp32"
    assert (res.variant_dir / REPORT_FILE).is_file()
    assert not any(p.name.startswith(".") for p in (nd / CONVERTED_DIR).iterdir())  # staging removed
    assert [v["variant"] for v in list_converted(nd)] == [res.variant_dir.name]
    # BT-05.01.08: graph optimized (never more nodes than the traced graph) and speed measured
    opt = desc["optimization"]
    assert opt["nodes_after"] <= opt["nodes_before"] and opt["method"].startswith("onnxruntime basic")
    perf = res.report["performance"]
    assert perf["native_ms"] > 0 and perf["converted_ms"] > 0 and perf["runs"] == 10


def test_optimization_can_be_turned_off(native: Callable[[str], Path], registry: ArchitectureRegistry) -> None:
    nd = native("detection")
    res = convert(ConvertRequest(nd, "onnx", "fp32"), registry, ConvertOptions(optimize=False, speed_runs=0))
    desc = json.loads((res.variant_dir / DESCRIPTOR_FILE).read_text(encoding="utf-8"))
    assert "optimization" not in desc and res.report["performance"] is None and res.report["status"] == "passed"


def test_fp16_and_int8_are_judged_on_accuracy(
    native: Callable[[str], Path], registry: ArchitectureRegistry, tmp_path: Path
) -> None:
    nd = native("classification")
    acc = _labelled(tmp_path / "proj")
    opts = ConvertOptions(accuracy=acc)
    fp16 = convert(ConvertRequest(nd, "onnx", "fp16"), registry, opts)
    c = _checks(fp16.report)
    assert c["accuracy_within_limit"]["passed"] and "native" in c["accuracy_within_limit"]
    assert any(i.data_type == onnx.TensorProto.FLOAT16 for i in onnx.load(str(fp16.variant_dir / "model.onnx")).graph.initializer)
    cal = _pictures(tmp_path / "cal", 10, seed=1)
    int8 = convert(ConvertRequest(nd, "onnx", "int8", calibration_images=cal), registry, opts)
    graph = onnx.load(str(int8.variant_dir / "model.onnx")).graph
    assert any(n.op_type == "QuantizeLinear" for n in graph.node)
    assert _checks(int8.report)["accuracy_within_limit"]["passed"]
    assert "QDQ" in json.dumps(int8.report) + (int8.variant_dir / DESCRIPTOR_FILE).read_text(encoding="utf-8")


def test_detector_fp16_converts(native: Callable[[str], Path], registry: ArchitectureRegistry, tmp_path: Path) -> None:
    nd = native("detection")
    root = tmp_path / "proj"
    pics = _pictures(root / "test", 6, seed=3)
    items = [
        {"path": str(p.relative_to(root)).replace("\\", "/"), "objects": [{"label": i % 3, "box": [4, 4, 20, 16]}]}
        for i, p in enumerate(pics)
    ]
    res = convert(
        ConvertRequest(nd, "onnx", "fp16"), registry, ConvertOptions(accuracy=AccuracyRequest(root, items, max_drop=1.0))
    )
    assert res.report["status"] == "passed"


# ---------------------------------------------------------------- refusals (nothing is written)


def test_reduced_precision_needs_labelled_pictures(native: Callable[[str], Path], registry: ArchitectureRegistry) -> None:
    nd = native()
    with pytest.raises(EngineError) as e:
        convert(ConvertRequest(nd, "onnx", "fp16"), registry)
    assert e.value.code.value == "BT-ENG-4105"
    with pytest.raises(EngineError) as e:
        convert(ConvertRequest(nd, "onnx", "int8"), registry, ConvertOptions(accuracy=AccuracyRequest(nd, [])))
    assert e.value.code.value == "BT-ENG-4105"  # no calibration pictures
    assert not (nd / CONVERTED_DIR).exists() or not any((nd / CONVERTED_DIR).iterdir())


def test_too_few_calibration_pictures(native: Callable[[str], Path], registry: ArchitectureRegistry, tmp_path: Path) -> None:
    nd = native()
    with pytest.raises(EngineError) as e:
        convert(
            ConvertRequest(nd, "onnx", "int8", calibration_images=_pictures(tmp_path / "c", 3)),
            registry,
            ConvertOptions(accuracy=_labelled(tmp_path / "proj")),
        )
    assert e.value.code.value == "BT-ENG-4105"
    assert not any((nd / CONVERTED_DIR).iterdir())  # staging cleaned up


@pytest.mark.parametrize(("target", "precision", "code"), [("nope", "fp32", "BT-ENG-4101"), ("hailo-hef", "fp32", "BT-ENG-4101")])
def test_unsupported_targets(
    target: str, precision: str, code: str, native: Callable[[str], Path], registry: ArchitectureRegistry
) -> None:
    with pytest.raises(EngineError) as e:
        convert(ConvertRequest(native(), target, precision), registry)
    assert e.value.code.value == code


def test_missing_toolchain_is_reported(
    native: Callable[[str], Path], registry: ArchitectureRegistry, monkeypatch: pytest.MonkeyPatch
) -> None:
    backend = get_backend("openvino")
    monkeypatch.setattr(type(backend), "missing", lambda self: "OpenVINO is not installed (pip install openvino).")
    with pytest.raises(EngineError) as e:
        convert(ConvertRequest(native(), "openvino", "fp32"), registry)
    assert e.value.code.value == "BT-ENG-4102" and "pip install" in e.value.message


def test_bad_opset_and_existing_output(native: Callable[[str], Path], registry: ArchitectureRegistry) -> None:
    nd = native()
    with pytest.raises(EngineError):
        convert(ConvertRequest(nd, "onnx", "fp32", opset=9), registry)
    first = convert(ConvertRequest(nd, "onnx", "fp32"), registry)
    before = (first.variant_dir / "model.onnx").read_bytes()
    with pytest.raises(EngineError) as e:
        convert(ConvertRequest(nd, "onnx", "fp32"), registry)
    assert e.value.code.value == "BT-ENG-4012"
    assert (first.variant_dir / "model.onnx").read_bytes() == before


def test_damaged_native_export_is_refused(native: Callable[[str], Path], registry: ArchitectureRegistry) -> None:
    nd = native()
    weights = next(nd.glob("*.safetensors"))
    data = bytearray(weights.read_bytes())
    data[-1] ^= 1
    weights.write_bytes(bytes(data))
    with pytest.raises(EngineError) as e:
        convert(ConvertRequest(nd, "onnx", "fp32"), registry)
    assert e.value.code.value == "BT-ENG-4019"


def test_accuracy_drop_fails_with_report(
    native: Callable[[str], Path], registry: ArchitectureRegistry, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A converted model that loses accuracy is refused (BT-ENG-4107) and nothing is published."""
    import biotensor_engine.export.convert as conv

    nd = native()
    real = conv.run_converted

    def worse(runner: Any, task: str, x: Any, batch: Any) -> Any:
        out = real(runner, task, x, batch)
        out["logits"] = out["logits"].flip(-1)  # a broken conversion: classes reversed
        return out

    monkeypatch.setattr(conv, "run_converted", worse)
    acc = _labelled(tmp_path / "proj", 30)
    with pytest.raises(EngineError) as e:
        convert(ConvertRequest(nd, "onnx", "fp32"), registry, ConvertOptions(accuracy=AccuracyRequest(acc.root, acc.items, 0.0)))
    assert e.value.code.value in ("BT-ENG-4106", "BT-ENG-4107")
    assert e.value.report is not None and e.value.report["status"] == "failed"
    assert not any((nd / CONVERTED_DIR).iterdir())


def test_test_pictures_outside_project_are_refused(
    native: Callable[[str], Path], registry: ArchitectureRegistry, tmp_path: Path
) -> None:
    root = tmp_path / "proj"
    root.mkdir()
    outside = _pictures(tmp_path / "elsewhere", 1)[0]
    acc = AccuracyRequest(root, [{"path": "../elsewhere/" + outside.name, "label": 0}])
    with pytest.raises(EngineError) as e:
        convert(ConvertRequest(native(), "onnx", "fp16"), registry, ConvertOptions(accuracy=acc))
    assert e.value.code.value == "BT-ENG-4105"


def test_available_targets_lists_every_format() -> None:
    targets = {t["target"]: t for t in available_targets()}
    assert set(targets) == {"onnx", "openvino", "tensorrt", "tflite", "hailo-hef"}
    assert targets["onnx"]["available"] is True
    assert targets["hailo-hef"]["available"] is False  # Hailo DFC is not installed on this computer (BLOCKED)


def test_cli_targets_and_convert(native: Callable[[str], Path], tmp_path: Path) -> None:
    """The worker command Vision Forge's host runs: ``python -m biotensor_engine.cli convert --request file``."""
    import os
    import subprocess
    import sys

    nd = native()
    # the CLI uses the production catalog: give it a model that is in it (fixture models are not)
    req = tmp_path / "req.json"
    req.write_text(json.dumps({"artifact": str(nd), "target": "nope", "precision": "fp32"}), encoding="utf-8")
    env = {**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parents[1])}
    out = subprocess.run(
        [sys.executable, "-m", "biotensor_engine.cli", "targets"], capture_output=True, text=True, env=env, timeout=300
    )
    assert out.returncode == 0 and "onnx" in out.stdout
    out = subprocess.run(
        [sys.executable, "-m", "biotensor_engine.cli", "convert", "--request", str(req)],
        capture_output=True,
        text=True,
        env=env,
        timeout=300,
    )
    assert out.returncode != 0
    last = json.loads(out.stdout.strip().splitlines()[-1])
    assert last["code"] == "BT-ENG-4101" and str(tmp_path) not in out.stdout
    shutil.rmtree(nd)


def test_tflite_conversion_cannot_reach_the_network() -> None:
    """onnx2tf would download a pickled sample file from GitHub; during conversion it gets local pictures and
    any ``requests`` call fails. Everything is put back afterwards."""
    pytest.importorskip("onnx2tf")
    import onnx2tf.onnx2tf as core
    import onnx2tf.utils.common_functions as common
    import requests

    from biotensor_engine.export.backends.tflite_backend import _NoNetwork

    before = (core.download_test_image_data, common.download_test_image_data, requests.get, requests.Session.request)
    samples = np.zeros((2, 8, 8, 3), np.float32)
    with _NoNetwork(samples):
        assert core.download_test_image_data() is samples
        assert common.download_test_image_data() is samples
        with pytest.raises(RuntimeError, match="network access is disabled"):
            requests.get("https://example.invalid/", timeout=1)
        with pytest.raises(RuntimeError, match="network access is disabled"):
            requests.Session().get("https://example.invalid/", timeout=1)
    after = (core.download_test_image_data, common.download_test_image_data, requests.get, requests.Session.request)
    assert after == before


@pytest.mark.parametrize("task", ["detection", "instance-segmentation"])
def test_tensorrt_detectors_become_a_tensorrt_ep_graph(
    task: str, native: Callable[[str], Path], registry: ArchitectureRegistry
) -> None:
    """BT-05.01.03: detection / segmentation go to the ONNX Runtime TensorRT EP (MODEL_CONVERSION §5)."""
    if get_backend("tensorrt").missing():
        pytest.skip("TensorRT / CUDA not installed")
    res = convert(ConvertRequest(native(task), "tensorrt", "fp32"), registry)
    assert res.report["status"] == "passed", [c for c in res.report["checks"] if not c["passed"]]
    assert res.variant_dir.name == "tensorrt-fp32-ep"
    desc = json.loads((res.variant_dir / DESCRIPTOR_FILE).read_text(encoding="utf-8"))
    assert desc["target"] == "tensorrt" and desc["hardware"] == "ep" and desc["file"] == "model.onnx"
    assert desc["execution"]["provider"] == "TensorrtExecutionProvider"
    assert "RoiAlign" in desc["execution"]["excluded_operators"]
    checks = _checks(res.report)
    assert checks["compat.onnx_checker"]["passed"] and checks["compat.loads_on_cpu_runtime"]["passed"]
