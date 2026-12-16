"""BT-06.04.08-10: Sample Dataset, Sample Project and Sample Workflow for Vision Forge (ALL SAMPLE DATA).

    cd 03-VISION-FORGE/host
    uv run python ../samples/make_samples.py --out <folder> [--images 60]

Makes, from a fixed seed (same output every time):
  dataset-shapes-detection/   synthetic pictures of circles, squares and triangles + YOLO labels (classes.txt)
                              and the same boxes as COCO (annotations.coco.json)
  dataset-shapes-classification/   one shape per picture, a folder per class (imagefolder)
  workflow-sample.json        Input -> Model -> Output graph (choose the model after training)
  Sample-Shapes-(ตัวอย่าง)-backup-<time>.zip   a Vision Forge project with the detection dataset imported and the
                              sample workflow saved; open it with "Import Project" in Vision Forge.

The pictures are drawn by this script: no real photos and no customer data. Every name says "Sample".
The project is written with the engine host's own services, so it is the same format the app makes; the licence
check is bypassed only inside this build script (the app still needs a licence to open it).
"""
from __future__ import annotations

import argparse
import json
import random
import tempfile
import time
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw

CLASSES = ["circle", "square", "triangle"]
SIZE = 160
SEED = 20261216

SAMPLE_WORKFLOW = {
    "name": "Sample - count shapes",
    "graph": {
        "nodes": [
            {"id": "in", "kind": "input", "x": 40, "y": 120, "config": {"source": "project"}},
            {"id": "detect", "kind": "model", "x": 260, "y": 120,
             "config": {"export": "", "threshold": 0.5, "classes": CLASSES, "crop": False, "label": "Shapes"}},
            {"id": "out", "kind": "output", "x": 480, "y": 120, "config": {"format": "csv"}},
        ],
        "edges": [{"from": "in", "to": "detect"}, {"from": "detect", "to": "out"}],
    },
    "note": "Sample workflow (ตัวอย่าง): after training and exporting a model, pick it in the Model node.",
}


def _shape(draw: ImageDraw.ImageDraw, kind: str, box: tuple[int, int, int, int], color: tuple[int, int, int]) -> None:
    x0, y0, x1, y1 = box
    if kind == "circle":
        draw.ellipse(box, fill=color)
    elif kind == "square":
        draw.rectangle(box, fill=color)
    else:
        draw.polygon([((x0 + x1) // 2, y0), (x1, y1), (x0, y1)], fill=color)


def _picture(rng: random.Random, count: int) -> tuple[Image.Image, list[tuple[int, tuple[int, int, int, int]]]]:
    bg = tuple(rng.randint(20, 70) for _ in range(3))
    img = Image.new("RGB", (SIZE, SIZE), bg)  # type: ignore[arg-type]
    draw = ImageDraw.Draw(img)
    objects: list[tuple[int, tuple[int, int, int, int]]] = []
    for _ in range(count):
        for _attempt in range(20):
            s = rng.randint(28, 56)
            x0, y0 = rng.randint(4, SIZE - s - 4), rng.randint(4, SIZE - s - 4)
            box = (x0, y0, x0 + s, y0 + s)
            if all(box[2] < b[0] or box[0] > b[2] or box[3] < b[1] or box[1] > b[3] for _, b in objects):
                break
        else:
            continue
        cls = rng.randrange(len(CLASSES))
        _shape(draw, CLASSES[cls], box, (rng.randint(150, 255), rng.randint(90, 230), rng.randint(40, 200)))
        objects.append((cls, box))
    return img, objects


def make_detection(out: Path, n: int) -> Path:
    rng = random.Random(SEED)  # noqa: S311 - sample pictures, not security
    root = out / "dataset-shapes-detection"
    (root / "images").mkdir(parents=True, exist_ok=True)
    (root / "labels").mkdir(exist_ok=True)
    (root / "classes.txt").write_text("\n".join(CLASSES) + "\n", encoding="utf-8")
    coco: dict[str, Any] = {"info": {"description": "BIOTENSOR sample shapes (synthetic, not real data)"},
                            "categories": [{"id": i + 1, "name": c} for i, c in enumerate(CLASSES)],
                            "images": [], "annotations": []}
    ann_id = 1
    for i in range(n):
        img, objects = _picture(rng, rng.randint(1, 3))
        name = f"sample-{i:03d}.png"
        img.save(root / "images" / name)
        lines = []
        for cls, (x0, y0, x1, y1) in objects:
            w, h = x1 - x0, y1 - y0
            lines.append(f"{cls} {(x0 + w / 2) / SIZE:.6f} {(y0 + h / 2) / SIZE:.6f} {w / SIZE:.6f} {h / SIZE:.6f}")
            coco["annotations"].append({"id": ann_id, "image_id": i + 1, "category_id": cls + 1,
                                        "bbox": [x0, y0, w, h], "area": w * h, "iscrowd": 0})
            ann_id += 1
        (root / "labels" / f"sample-{i:03d}.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
        coco["images"].append({"id": i + 1, "file_name": f"images/{name}", "width": SIZE, "height": SIZE})
    (root / "annotations.coco.json").write_text(json.dumps(coco, indent=1), encoding="utf-8")
    (root / "README.txt").write_text(
        "BIOTENSOR sample dataset (ตัวอย่าง): synthetic shapes drawn by make_samples.py, not real data.\n"
        "Import in Vision Forge: Dataset -> import annotations -> YOLO (this folder) or COCO "
        "(annotations.coco.json).\n", encoding="utf-8")
    return root


def make_classification(out: Path, n: int) -> Path:
    rng = random.Random(SEED + 1)  # noqa: S311 - sample pictures, not security
    root = out / "dataset-shapes-classification"
    for c in CLASSES:
        (root / c).mkdir(parents=True, exist_ok=True)
    for i in range(n):
        cls = i % len(CLASSES)
        img = Image.new("RGB", (SIZE, SIZE), tuple(rng.randint(20, 70) for _ in range(3)))  # type: ignore[arg-type]
        s = rng.randint(60, 110)
        x0, y0 = rng.randint(4, SIZE - s - 4), rng.randint(4, SIZE - s - 4)
        _shape(ImageDraw.Draw(img), CLASSES[cls], (x0, y0, x0 + s, y0 + s),
               (rng.randint(150, 255), rng.randint(90, 230), rng.randint(40, 200)))
        img.save(root / CLASSES[cls] / f"sample-{i:03d}.png")
    return root


def _wait(jobs: Any, job_id: str, timeout: float = 300) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        job = jobs.get({"id": job_id})
        if job["status"] not in ("queued", "running"):
            if job["status"] != "completed":
                raise RuntimeError(f"job {job_id} ended {job['status']}: {job.get('error')}")
            return job
        time.sleep(0.1)
    raise TimeoutError(job_id)


def make_project(out: Path, dataset: Path) -> Path:
    from bt_license_client import LicenseStatus, State

    from bt_forge_host.backup import BackupService
    from bt_forge_host.dataset import DatasetService
    from bt_forge_host.dataset_tools import DatasetTools
    from bt_forge_host.jobs import Jobs
    from bt_forge_host.project_service import ProjectService
    from bt_forge_host.workflow import WorkflowService, clean_graph

    sample_licence = LicenseStatus(state=State.ACTIVE, product="vision-forge", edition="sample",
                                   entitlements={"forge.task.detection": True, "forge.workflow.enabled": True,
                                                 "forge.workflow.max_ai_nodes": 2})
    projects = ProjectService("0.1.0", lambda: sample_licence)
    jobs = Jobs()
    dataset_service = DatasetService(projects, jobs)
    tools = DatasetTools(projects, jobs, dataset_service)
    workflow = WorkflowService(projects, jobs, None, lambda _g: {"ok": True})  # type: ignore[arg-type]
    backups = BackupService(projects, jobs, "0.1.0")
    with tempfile.TemporaryDirectory(prefix="btsample") as tmp:
        project = projects.create({"name": "Sample Shapes (ตัวอย่าง)", "task": "detection", "location": tmp})
        projects.open({"path": project["path"]})
        _wait(jobs, tools.import_annotations({"format": "yolo", "path": str(dataset)})["job_id"])
        workflow.save({"name": SAMPLE_WORKFLOW["name"], "graph": clean_graph(SAMPLE_WORKFLOW["graph"])})
        job = _wait(jobs, backups.backup({"destination": str(out)})["job_id"])
        projects.close({})
        return out / Path(job["result"]["file"]).name


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--images", type=int, default=60)
    ap.add_argument("--no-project", action="store_true", help="only the datasets and the workflow (no host needed)")
    args = ap.parse_args(argv)
    if args.out.exists() and any(args.out.iterdir()):
        raise SystemExit(f"{args.out} is not empty")
    args.out.mkdir(parents=True, exist_ok=True)
    det = make_detection(args.out, args.images)
    make_classification(args.out, args.images)
    (args.out / "workflow-sample.json").write_text(json.dumps(SAMPLE_WORKFLOW, indent=2, ensure_ascii=False),
                                                   encoding="utf-8")
    made = [det.name, "dataset-shapes-classification", "workflow-sample.json"]
    if not args.no_project:
        made.append(make_project(args.out, det).name)
    print(json.dumps({"out": str(args.out), "made": made}, ensure_ascii=False))
    return 0


if __name__ == "__main__":

    raise SystemExit(main())
