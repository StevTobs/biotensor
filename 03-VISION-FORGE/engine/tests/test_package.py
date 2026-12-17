"""BT-05.01.12-17: model package (.btpkg) from converted models: metadata, class mapping, examples, signature.

Fixture models and random pictures: TEST DATA ONLY.
"""

from __future__ import annotations

import json
import subprocess
import sys
import zipfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from PIL import Image

from biotensor_engine.errors import EngineError
from biotensor_engine.export import ExportRequest, export_native
from biotensor_engine.export.convert import ConvertRequest, convert
from biotensor_engine.export.package import PackageRequest, build_package, class_mapping, verify_package
from biotensor_engine.models import ArchitectureRegistry

biotensor_package = pytest.importorskip("biotensor_package")


@pytest.fixture
def converted(make_request: Callable[..., ExportRequest], registry: ArchitectureRegistry) -> Callable[[str], Path]:
    def make(task: str = "classification") -> Path:
        nd = export_native(make_request(task), registry).artifact_dir
        convert(ConvertRequest(nd, "onnx", "fp32"), registry)
        return nd

    return make


def _req(nd: Path, out: Path, **kw: Any) -> PackageRequest:
    fields: dict[str, Any] = {
        "native_dir": nd,
        "variants": ["onnx-fp32"],
        "output_dir": out,
        "file_name": "model",
        "name": "Test model",
    }
    fields.update(kw)
    return PackageRequest(**fields)


@pytest.mark.parametrize("task", ["classification", "detection", "instance-segmentation"])
def test_package_metadata_and_example(
    task: str, converted: Callable[[str], Path], registry: ArchitectureRegistry, tmp_path: Path
) -> None:
    nd = converted(task)
    res = build_package(_req(nd, tmp_path, evaluation={"split": "test", "images": 4, "metrics": {"score": 0.5}}), registry)
    m = res.manifest
    assert m["format"] == "btpkg" and m["format_version"] == "1.1" and m["task"] == task
    assert [c["id"] for c in m["classes"]] == list(range(len(m["classes"]))) and all(
        c["color"].startswith("#") for c in m["classes"]
    )
    model = m["models"][0]
    assert model["path"].startswith("models/") and model["format"] == "onnx" and model["opset"] == 17
    assert model["input_name"] == "images" and model["outputs"]
    assert (
        m["output"]["decoder"]
        == {"classification": "softmax", "detection": "detr-boxes", "instance-segmentation": "detr-boxes-masks"}[task]
    )
    assert {e["path"] for e in m["extras"]} == {"examples/infer_onnx.py", "examples/rest_client.py", "examples/README.md"}
    summary = verify_package(res.path)
    assert summary["signature"] == "unsigned" and summary["files_checked"] == 5
    # BT-05.01.15: the bundled Python example runs from the unzipped package in its own process
    x = tmp_path / "x"
    with zipfile.ZipFile(res.path) as z:
        z.extractall(x)
    pic = tmp_path / "pic.png"
    Image.fromarray(np.random.default_rng(0).integers(0, 255, (30, 40, 3), dtype=np.uint8)).save(pic)
    r = subprocess.run(
        [sys.executable, "-I", str(x / "examples" / "infer_onnx.py"), str(pic), "--threshold", "0.0"],
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert r.returncode == 0, r.stderr[-2000:]
    line = json.loads(r.stdout.splitlines()[0])
    assert line["width"] == 40 and line["height"] == 30 and line["results"]
    names = {c["name"] for c in m["classes"]}
    assert all(res_["class_name"] in names for res_ in line["results"])


def test_signed_package_and_tampering(converted: Callable[[str], Path], registry: ArchitectureRegistry, tmp_path: Path) -> None:
    from biotensor_package import generate_private_key, key_id, public_key_b64, save_private_key

    key = generate_private_key()
    pem = tmp_path / "keys" / "signing.pem"
    pem.parent.mkdir()
    save_private_key(key, pem)
    res = build_package(_req(converted(), tmp_path, signing_key=pem), registry)
    trusted = {key_id(key): public_key_b64(key)}
    assert verify_package(res.path, trusted, require_trusted=True)["signature"] == "trusted"
    assert verify_package(res.path)["signature"] == "untrusted"  # valid, but this computer does not trust the key
    # change one class name and keep everything else: the signature no longer matches
    bad = tmp_path / "bad.btpkg"
    with zipfile.ZipFile(res.path) as zi, zipfile.ZipFile(bad, "w") as zo:
        for info in zi.infolist():
            data = zi.read(info)
            if info.filename == "manifest.json":
                man = json.loads(data)
                man["classes"][0]["name"] = "renamed"
                data = json.dumps(man).encode()
            zo.writestr(info, data)
    with pytest.raises(EngineError) as e:
        verify_package(bad, trusted, require_trusted=True)
    assert e.value.code.value == "BT-ENG-4109"
    with zipfile.ZipFile(res.path) as z:  # the private key stays on this computer
        assert not any(n.endswith(".pem") for n in z.namelist())


def test_package_refusals(converted: Callable[[str], Path], registry: ArchitectureRegistry, tmp_path: Path) -> None:
    nd = converted()
    for kw, code in [
        ({"variants": []}, "BT-ENG-4108"),
        ({"variants": ["onnx-fp16"]}, "BT-ENG-4108"),
        ({"variants": ["../x"]}, "BT-ENG-4108"),
        ({"file_name": "../evil"}, None),
        ({"version": "1.0"}, None),
        ({"score_threshold": 2.0}, None),
        ({"output_dir": tmp_path / "missing"}, None),
        ({"class_colors": {0: "red"}}, None),
    ]:
        with pytest.raises(EngineError) as e:
            build_package(_req(nd, tmp_path, **kw), registry)
        if code:
            assert e.value.code.value == code, kw
    first = build_package(_req(nd, tmp_path), registry)
    before = first.path.read_bytes()
    with pytest.raises(EngineError) as e:
        build_package(_req(nd, tmp_path), registry)
    assert e.value.code.value == "BT-ENG-4012" and first.path.read_bytes() == before


def test_converted_model_changed_after_conversion(
    converted: Callable[[str], Path], registry: ArchitectureRegistry, tmp_path: Path
) -> None:
    nd = converted()
    f = nd / "converted" / "onnx-fp32" / "model.onnx"
    f.write_bytes(f.read_bytes() + b"\0")
    with pytest.raises(EngineError) as e:
        build_package(_req(nd, tmp_path), registry)
    assert e.value.code.value == "BT-ENG-4108" and "convert it again" in e.value.message
    assert not list(tmp_path.glob("*.btpkg"))


def test_class_mapping_rules() -> None:
    assert class_mapping([{"id": 1, "name": "b"}, {"id": 0, "name": "a"}], {1: "#00ff00"}) == [
        {"id": 0, "name": "a", "color": "#39E6B0"},
        {"id": 1, "name": "b", "color": "#00FF00"},
    ]
    for bad in ([{"id": 0, "name": "a"}, {"id": 2, "name": "b"}], [{"id": 0, "name": "a"}, {"id": 1, "name": "a"}]):
        with pytest.raises(EngineError):
            class_mapping(bad, {})


def test_without_examples_and_with_requirements(
    converted: Callable[[str], Path], registry: ArchitectureRegistry, tmp_path: Path
) -> None:
    res = build_package(_req(converted(), tmp_path, include_examples=False, runtime_requires=["runtime.api.enabled"]), registry)
    assert "extras" not in res.manifest and res.manifest["runtime"]["requires"] == ["runtime.api.enabled"]
    with zipfile.ZipFile(res.path) as z:
        assert all(n == "manifest.json" or n.startswith("models/") for n in z.namelist())


def test_cli_verify(converted: Callable[[str], Path], registry: ArchitectureRegistry, tmp_path: Path) -> None:
    import os

    res = build_package(_req(converted(), tmp_path), registry)
    env = {**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parents[1])}
    out = subprocess.run(
        [sys.executable, "-m", "biotensor_engine.cli", "verify", "--package", str(res.path)],
        capture_output=True,
        text=True,
        env=env,
        timeout=300,
    )
    assert out.returncode == 0, out.stderr[-1000:]
    last = json.loads(out.stdout.strip().splitlines()[-1])
    assert last["event"] == "result" and last["signature"] == "unsigned" and last["task"] == "classification"
    out = subprocess.run(
        [sys.executable, "-m", "biotensor_engine.cli", "verify", "--package", str(res.path), "--require-trusted"],
        capture_output=True,
        text=True,
        env=env,
        timeout=300,
    )
    assert out.returncode == 1 and json.loads(out.stdout.strip().splitlines()[-1])["code"] == "BT-ENG-4109"


def test_tensorrt_ep_variant_is_packaged_as_onnx_file(
    converted: Callable[[str], Path], registry: ArchitectureRegistry, tmp_path: Path
) -> None:
    """BT-05.01.03: the TensorRT EP variant keeps its .onnx name; format tensorrt, target 'ep'."""
    from biotensor_engine.export.backends import get_backend

    if get_backend("tensorrt").missing():
        pytest.skip("TensorRT / CUDA not installed")
    nd = converted("detection")
    convert(ConvertRequest(nd, "tensorrt", "fp32"), registry)
    res = build_package(_req(nd, tmp_path, variants=["tensorrt-fp32-ep", "onnx-fp32"]), registry)
    trt, onnx_entry = res.manifest["models"]
    assert trt["path"] == "models/tensorrt-fp32-ep.onnx" and trt["format"] == "tensorrt" and trt["target"] == "ep"
    assert onnx_entry["format"] == "onnx"
    assert verify_package(res.path)["signature"] == "unsigned"
