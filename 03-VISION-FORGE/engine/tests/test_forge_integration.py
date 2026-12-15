"""BT-05.01.01 Scenario 34-35: models trained by Vision Forge (BT-04.05) go through native export and reload.

Runs the same worker commands the Forge engine host starts (``python -m biotensor_engine.cli train / export /
predict``), each in its own process, on the production model catalog with small sample pictures
(``pretrained: false``, so no weights are downloaded). The pictures are synthetic test data, not customer data.
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest
import torch
from PIL import Image, ImageDraw

from biotensor_engine.models.catalog import DEFAULT_BY_TASK

ENGINE = Path(__file__).resolve().parents[1]
DEVICES = ["cpu", pytest.param("cuda", marks=pytest.mark.skipif(not torch.cuda.is_available(), reason="NOT RUN: no CUDA"))]


def _worker(*args: str) -> list[dict[str, Any]]:
    env = {**os.environ, "PYTHONPATH": str(ENGINE)}
    proc = subprocess.run(
        [sys.executable, "-m", "biotensor_engine.cli", *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
        timeout=600,
        check=False,
    )
    events = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert proc.returncode == 0, events[-1:] if events else proc.stderr[-2000:]
    return events


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _project(root: Path, task: str, device: str) -> dict[str, Any]:
    (root / "images").mkdir(parents=True)
    items: list[dict[str, Any]] = []
    splits = ["train", "train", "train", "train", "val", "val", "test", "test"]
    for i, split in enumerate(splits):
        label = i % 2
        im = Image.new("RGB", (64, 64), (30, 30, 30))
        color = (230, 90, 40) if label == 0 else (40, 120, 230)
        ImageDraw.Draw(im).rectangle([8 + i, 8, 40 + i, 40], fill=color)
        im.save(root / "images" / f"{i}.png")
        item: dict[str, Any] = {"path": f"images/{i}.png", "split": split}
        if task == "classification":
            item["label"] = label
        elif task == "detection":
            item["objects"] = [{"label": label, "box": [8 + i, 8, 32, 32]}]
        else:
            item["objects"] = [{"label": label, "polygon": [[8 + i, 8], [40 + i, 8], [40 + i, 40], [8 + i, 40]]}]
        items.append(item)
    return {
        "task": task,
        "project_dir": str(root),
        "classes": [{"id": 0, "name": "orange"}, {"id": 1, "name": "blue"}],
        "items": items,
        "config": {
            "architecture": DEFAULT_BY_TASK[task],
            "epochs": 1,
            "batch_size": 2,
            "learning_rate": 0.0005,
            "image_size": 64,
            "seed": 1,
            "patience": 5,
            "pretrained": False,
            "device": device,
            "optimizer": "sgd",
            "augment": {"flip": False, "color": False, "scale": False},
        },
    }


@pytest.mark.parametrize("device", DEVICES)
@pytest.mark.parametrize("task", ["classification", "detection", "instance-segmentation"])
def test_forge_trained_model_exports_and_reloads(tmp_path: Path, task: str, device: str) -> None:
    manifest = _project(tmp_path / "project", task, device)
    run = tmp_path / "project" / "runs" / "1"
    run.mkdir(parents=True)
    (run / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

    done = _worker("train", "--manifest", str(run / "manifest.json"))[-1]  # S34: Forge training output
    assert done["event"] == "done"
    checkpoint = run / done["checkpoint"]
    before = _sha(checkpoint)
    assert before == done["sha256"]

    exports = tmp_path / "project" / "exports"
    exports.mkdir()
    request = {
        "checkpoint": str(checkpoint),
        "output_dir": str(exports),
        "name": f"{task}-v1",
        "task": task,
        "architecture": DEFAULT_BY_TASK[task],
        "classes": manifest["classes"],
        "input": done["input"],
    }
    (tmp_path / "export.json").write_text(json.dumps(request), encoding="utf-8")
    result = _worker("export", "--request", str(tmp_path / "export.json"))[-1]
    report = result["report"]
    assert report["status"] == "passed"
    assert all(c["passed"] for c in report["checks"]), [c for c in report["checks"] if not c["passed"]]
    assert _sha(checkpoint) == before  # S07 on a real checkpoint
    artifact = exports / result["artifact"]
    assert sorted(p.name for p in artifact.iterdir()) == ["export_report.json", "model.safetensors", "native.json"]
    assert str(tmp_path) not in (artifact / "export_report.json").read_text(encoding="utf-8")

    # S35: a new process loads the artifact the way Vision Forge's test-image screen does (always on CPU,
    # so with device="cuda" this also covers S33: a GPU-trained model reloads on CPU)
    pred = _worker("predict", "--artifact", str(artifact), "--image", str(tmp_path / "project" / "images" / "6.png"))[-1]
    assert pred["event"] == "result"
    names = {c["name"] for c in manifest["classes"]}
    assert all(p["name"] in names and 0.0 <= p["score"] <= 1.0 for p in pred["predictions"])
    if task == "classification":
        assert len(pred["predictions"]) == 2
