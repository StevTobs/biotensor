"""B-03: a Vision Runtime package (.btpkg, ONNX FP32) from the Export page, and the Runtime gives the same results
as Forge (sample pictures; test weights only; unsigned packages in the test folder).

The engine and Vision Runtime venvs are the developer ones. The shared package library (biotensor_package) ships as
a wheel in the installer; here it comes from the 07-SHARED source through PYTHONPATH (no venv is changed).
"""
from __future__ import annotations

import dataclasses
import json
import os
import subprocess
import zipfile
from pathlib import Path
from typing import Any

import pytest

from bt_forge_host.project_service import TASK_NOT_LICENSED
from bt_forge_host.rpc import INVALID_PARAMS, RpcError
from bt_forge_host.training import MODEL_NOT_FOUND, PACKAGE_FEATURE, PACKAGE_NOT_AVAILABLE, TrainingService

from .test_dataset import make_images, wait
from .test_project_service import err, status
from .test_project_settings import Licence
from .test_training import ENGINE_DIR, ENGINE_PY, FULL, labelled, training
from .test_training_shapes import PRO, needs_engine, shape_project

ROOT = Path(__file__).resolve().parents[3]
SHARED_SRC = ROOT / "07-SHARED" / "shared-sdk" / "btpkg" / "src"
RUNTIME_PY = ROOT / "04-VISION-RUNTIME" / "runtime" / ".venv" / "Scripts" / "python.exe"
RUNTIME_SRC = ROOT / "04-VISION-RUNTIME" / "runtime" / "src"
COMPARE = Path(__file__).with_name("runtime_compare_b03.py")
ONNX = {**FULL, PACKAGE_FEATURE: True}


def licence(entitlements: dict, edition: str = "professional") -> Licence:
    return Licence(dataclasses.replace(status(entitlements=entitlements), edition=edition))


def test_package_needs_the_onnx_feature(tmp_path: Path) -> None:
    tr, *_ = training(tmp_path, licence(FULL))
    with pytest.raises(RpcError) as e:
        tr.package({"name": "Sample-model1"})
    assert err(e) == TASK_NOT_LICENSED and e.value.data["feature"] == PACKAGE_FEATURE


def test_package_checks_its_parameters(tmp_path: Path) -> None:
    tr, *_ = training(tmp_path, licence(ONNX))
    for bad in ({"name": "../x"}, {"name": 3}, {}, {"name": "ok", "signing_key": "C:/key.pem"}):
        with pytest.raises(RpcError) as e:
            tr.package(bad)
        assert err(e) == INVALID_PARAMS, bad
    with pytest.raises(RpcError) as e:
        tr.package({"name": "not-exported"})
    assert err(e) == MODEL_NOT_FOUND


def test_an_edition_the_package_format_does_not_know_is_refused(tmp_path: Path) -> None:
    # Education is in the format (1.2) and written as itself; an unknown edition is never written as another one
    tr, _ds, _projects, _jobs, folder = training(tmp_path, licence(ONNX, edition="runtime-pro"))
    (folder / "exports" / "Sample-model1").mkdir(parents=True)
    (folder / "exports" / "Sample-model1" / "native.json").write_text("{}", encoding="utf-8")
    with pytest.raises(RpcError) as e:
        tr.package({"name": "Sample-model1"})
    assert err(e) == PACKAGE_NOT_AVAILABLE and e.value.data["reason"] == "edition"
    assert not list((folder / "exports" / "Sample-model1").glob("*.btpkg"))


needs_runtime = pytest.mark.skipif(not (RUNTIME_PY.is_file() and SHARED_SRC.is_dir()),
                                   reason="Vision Runtime venv or 07-SHARED source not on this machine")


def _trained(tmp_path: Path, task: str, edition: str = "professional") -> tuple[TrainingService, Any, Any, Path, str]:
    if task == "classification":
        tr, ds, projects, jobs, folder = training(tmp_path, licence(ONNX, edition=edition), engine=True)
        labelled(ds, jobs, tmp_path, {"circle": 12, "square": 12})
        cfg = {"epochs": 2, "batch_size": 8, "image_size": 96}
    else:
        tr, ds, projects, jobs, folder, _shapes, _cid = shape_project(tmp_path, task)
        projects._license_status = lambda: dataclasses.replace(  # type: ignore[method-assign]
            status(entitlements={**PRO, PACKAGE_FEATURE: True}), edition="professional")
        cfg = {"epochs": 2, "batch_size": 2, "image_size": 96}
    job = wait(jobs, tr.start(cfg)["job_id"], timeout=900)
    assert job["status"] == "completed", job
    model = tr.runs({})["runs"][0]["model"]
    ex = wait(jobs, tr.export({"model_id": model["id"]})["job_id"], timeout=300)
    assert ex["status"] == "completed" and ex["result"]["status"] == "passed", ex
    return tr, projects, jobs, folder, tr.exports({})["exports"][0]["name"]


@needs_engine
@needs_runtime
@pytest.mark.parametrize("task", ["classification", "detection", "instance-segmentation"])
def test_forge_package_opens_in_vision_runtime_with_the_same_results(tmp_path: Path, task: str, monkeypatch) -> None:
    monkeypatch.setenv("PYTHONPATH", str(SHARED_SRC))
    tr, projects, jobs, folder, name = _trained(tmp_path, task)
    started = tr.package({"name": name})
    done = wait(jobs, started["job_id"], timeout=900)
    assert done["status"] == "completed", done
    res = done["result"]
    pkg = folder / "exports" / name / res["package"]
    assert pkg.is_file() and res["bytes"] == pkg.stat().st_size and res["format"] == "btpkg"
    assert res["models"] == [{"path": "models/onnx-fp32/model.onnx", "format": "onnx", "precision": "fp32"}] or (
        res["models"][0]["format"] == "onnx" and res["models"][0]["precision"] == "fp32"), res["models"]
    assert res["consistency"]["passed"] == res["consistency"]["checks"] > 0
    assert not res["signature"] or res["signature"] == "unsigned"
    assert not list((folder / "exports").glob(".*.json")), "request files are removed"

    # asking again reuses what was made (no second conversion)
    again = wait(jobs, tr.package({"name": name})["job_id"], timeout=300)
    assert again["status"] == "completed" and again["result"]["package"] == res["package"]
    assert again["result"]["consistency"] is None

    # Vision Runtime (its source, unchanged) opens the package; results match Forge's predict on the native export
    pictures = sorted(str(p) for p in (folder / "images").rglob("*.png"))[:6]
    pictures.append(str(make_images(tmp_path / "unseen", 1, seed=77, size=(96, 72))[0]))
    env = {**os.environ, "PYTHONPATH": os.pathsep.join([str(RUNTIME_SRC), str(SHARED_SRC)]), "PYTHONUTF8": "1"}
    out = subprocess.run([str(RUNTIME_PY), str(COMPARE), str(pkg), str(folder / "exports" / name),  # noqa: S603
                          str(ENGINE_PY), str(ENGINE_DIR), "0.05", *pictures],
                         capture_output=True, text=True, env=env, timeout=600, check=False)
    lines = [line for line in out.stdout.splitlines() if line.startswith("{")]
    assert lines, out.stdout[-500:] + out.stderr[-1500:]
    report = json.loads(lines[-1])
    print("B03", task, json.dumps(report))
    assert report["ok"], report
    assert report["task"] == task and report["pictures"] == len(pictures)
    projects.close({})


@needs_engine
@needs_runtime
def test_education_package_says_education_not_for_commercial_use_and_opens_in_runtime(
        tmp_path: Path, monkeypatch) -> None:
    """Task 2: Education (forge.export.onnx = true in the catalog) exports as Education, never as Professional."""
    monkeypatch.setenv("PYTHONPATH", str(SHARED_SRC))
    tr, projects, jobs, folder, name = _trained(tmp_path, "classification", edition="education")
    done = wait(jobs, tr.package({"name": name})["job_id"], timeout=900)
    assert done["status"] == "completed", done
    pkg = folder / "exports" / name / done["result"]["package"]
    with zipfile.ZipFile(pkg) as z:
        manifest = json.loads(z.read("manifest.json"))
    assert manifest["created_by"]["edition"] == "education"
    assert manifest["created_by"]["commercial_use"] is False
    assert manifest["format_version"] == "1.2"
    pictures = sorted(str(p) for p in (folder / "images").rglob("*.png"))[:3]
    env = {**os.environ, "PYTHONPATH": os.pathsep.join([str(RUNTIME_SRC), str(SHARED_SRC)]), "PYTHONUTF8": "1"}
    out = subprocess.run([str(RUNTIME_PY), str(COMPARE), str(pkg), str(folder / "exports" / name),  # noqa: S603
                          str(ENGINE_PY), str(ENGINE_DIR), "0.05", *pictures],
                         capture_output=True, text=True, env=env, timeout=600, check=False)
    lines = [line for line in out.stdout.splitlines() if line.startswith("{")]
    assert lines, out.stdout[-500:] + out.stderr[-1500:]
    assert json.loads(lines[-1])["ok"], lines[-1]
    projects.close({})
