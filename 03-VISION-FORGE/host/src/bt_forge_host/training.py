"""Training, evaluation results, native export and test prediction (BT-04.03.16 Split, BT-04.05 Training,
BT-04.06 Evaluation, BT-05.01.01 Export Native Model).

The AI work runs in the AI engine (03-VISION-FORGE/engine, PyTorch) as a separate process per job; this module
prepares its input from the project database, reads its JSON-line events and writes the results back.

- Split: stratified by class, fixed seed, recorded as a dataset_version with a manifest SHA-256.
- Metrics shown to the user come from the test split, which the trainer never uses to pick the model.
- Licence: training needs the project task's feature, export needs forge.export.native (has() only).
"""
from __future__ import annotations

import contextlib
import hashlib
import json
import os
import random
import re
import secrets
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .dataset_tools import write_jpeg
from .jobs import Job, JobFailed, Jobs
from .project_paths import inside
from .project_service import TASK_FEATURES, ProjectService
from .rpc import INVALID_PARAMS, RpcError, app_error, log

TRAINING_UNAVAILABLE = "BT-ENG-2201"
DATASET_NOT_READY = "BT-ENG-2202"
TRAINING_RUNNING = "BT-ENG-2203"
MODEL_NOT_FOUND = "BT-ENG-2204"
ENGINE_FAILED = "BT-ENG-2205"
QUEUE_FEATURE = "forge.training.queue"
VIDEO_UNREADABLE = "BT-ENG-2115"
VIDEO_SUFFIXES = (".mp4", ".avi", ".mov", ".mkv", ".wmv", ".m4v", ".webm")
MAX_VIDEO_FRAMES = 300
MAX_VIDEO_SECONDS = 600
# Instance Segmentation video test: the model's own masks are kept for the first objects of a frame, as many as the
# app shows in colour (renderer maskOverlay MASK_COLORS); boxes stay for up to 50.
FRAME_MASKS = 10
# Tested frames of the latest video tests, played with their boxes when the app cannot play the video itself
# (AVI, MKV, WMV ...; BT-04.06.11). Kept in <project>/cache/preview/<job id>/ (not in backups), newest few only.
PREVIEW_KEEP = 4
_JOB_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
LABEL_TIMEOUT = 6 * 3600

EXPORT_FEATURE = "forge.export.native"
# B-03: a Vision Runtime package (.btpkg) holds the model as ONNX FP32 (the only format of this release)
PACKAGE_FEATURE = "forge.export.onnx"
PACKAGE_VARIANT = "onnx-fp32"
# `created_by.edition` of the package schema (07-SHARED/api-contracts/model-package.schema.json, 1.2). The edition is
# written as the licence says, never as another one; whether it may export at all is `forge.export.onnx` (Host check).
PACKAGE_EDITIONS = ("lite", "professional", "enterprise", "education")
# Licence terms that a package records (FEATURE_MATRIX D-06): Education is not for commercial use (catalog
# entitlements.v1.json, owner 2026-12-16). Other editions state nothing, as before.
PACKAGE_COMMERCIAL_USE = {"education": False}
PACKAGE_NOT_AVAILABLE = "BT-ENG-2209"
PACKAGE_REFERENCE_PICTURES = 8
VERSIONING_FEATURE = "forge.dataset.versioning"  # B-08: train on a frozen dataset version
LIVE_CAMERA_FEATURE = "forge.eval.live_camera"   # B-08: frames from the live camera test
ADVANCED_FEATURE = "forge.training.advanced_mode"
# B-08: the settings only Advanced Mode shows (TrainingView); architecture / epochs (the presets) are for everyone.
ADVANCED_KEYS = ("batch_size", "learning_rate", "image_size", "device", "optimizer", "augment")
MIN_PER_CLASS = 3
RATIOS = {"train": 0.7, "val": 0.15, "test": 0.15}
PROBE_TIMEOUT = 120
SHORT_JOB_TIMEOUT = 300
MAX_EVENT_BYTES = 1024 * 1024

DEFAULTS = {"epochs": 20, "patience": 6, "learning_rate": 5e-4, "image_size": 224, "seed": 42, "pretrained": True}
_SLUG = re.compile(r"[^A-Za-z0-9._-]+")


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def stratified_split(by_class: dict[int, list[int]], seed: int) -> dict[int, str]:
    """image id -> split. Every class with >= 3 images gets at least one val and one test image."""
    rng = random.Random(seed)  # noqa: S311 (reproducible split, not security)
    out: dict[int, str] = {}
    for cls in sorted(by_class):
        ids = sorted(by_class[cls])
        rng.shuffle(ids)
        n = len(ids)
        n_test = max(1, round(n * RATIOS["test"])) if n >= 3 else 0
        n_val = max(1, round(n * RATIOS["val"])) if n >= 2 else 0
        for i, image_id in enumerate(ids):
            out[image_id] = "test" if i < n_test else "val" if i < n_test + n_val else "train"
    return out


_RANGES = {"epochs": (1, 300), "batch_size": (1, 512), "image_size": (64, 1024)}
AUGMENT_KEYS = ("flip", "vflip", "rotate", "scale", "color")
SHAPE_DEFAULTS = {"image_size": 512, "learning_rate": 5e-4, "epochs": 40, "patience": 10}
RESOURCE_INTERVAL = 3.0
TEST_METRICS = ("accuracy", "macro_precision", "macro_recall", "macro_f1", "map50", "map", "precision", "recall",
                "f1", "mean_iou")


def _check_config(config: dict[str, Any]) -> None:
    for key, (lo, hi) in _RANGES.items():
        v = config[key]
        if not isinstance(v, int) or isinstance(v, bool) or not lo <= v <= hi:
            raise RpcError(INVALID_PARAMS, f"{key} must be an integer from {lo} to {hi}")
    lr = config["learning_rate"]
    if not isinstance(lr, (int, float)) or isinstance(lr, bool) or not 1e-6 <= lr <= 1:
        raise RpcError(INVALID_PARAMS, "learning_rate must be between 1e-6 and 1")
    config["learning_rate"] = float(lr)
    if config["device"] not in ("auto", "cpu", "cuda") or not isinstance(config["pretrained"], bool):
        raise RpcError(INVALID_PARAMS, "device / pretrained invalid")
    if config.get("optimizer", "adamw") not in ("adamw", "sgd"):
        raise RpcError(INVALID_PARAMS, "optimizer must be adamw or sgd")
    augment = config.get("augment", {})
    if not isinstance(augment, dict) or not all(k in AUGMENT_KEYS and isinstance(v, bool) for k, v in augment.items()):
        raise RpcError(INVALID_PARAMS, f"augment takes booleans for {', '.join(AUGMENT_KEYS)}")


def primary_class(objects: list[dict[str, Any]]) -> int:
    """Most frequent class of an image's objects (lowest id on ties): used to stratify detection splits."""
    counts: dict[int, int] = {}
    for o in objects:
        counts[o["class_id"]] = counts.get(o["class_id"], 0) + 1
    return min(counts, key=lambda c: (-counts[c], c))


def resource_sample() -> dict[str, Any]:
    """CPU / RAM / GPU / VRAM use now (BT-04.05.33-35); missing values are left out."""
    from .hardware import _run, ram_info

    out: dict[str, Any] = {}
    with contextlib.suppress(Exception):
        ram = ram_info()
        out["ram_used_bytes"] = ram["total_bytes"] - ram["available_bytes"]
        out["ram_total_bytes"] = ram["total_bytes"]
    with contextlib.suppress(Exception):
        out["cpu_percent"] = _cpu_percent()
    with contextlib.suppress(Exception):
        line = _run(["nvidia-smi", "--query-gpu=utilization.gpu,memory.used,memory.total",
                     "--format=csv,noheader,nounits"], timeout=5).strip().splitlines()[0]
        util, used, total = (float(v) for v in line.split(","))
        out.update(gpu_percent=util, vram_used_bytes=int(used * 1024**2), vram_total_bytes=int(total * 1024**2))
    return out


_cpu_last: list[tuple[int, int]] = []


def _cpu_percent() -> float:
    """System CPU use since the previous call (Windows GetSystemTimes; os.getloadavg elsewhere)."""
    if os.name != "nt":
        return min(100.0, os.getloadavg()[0] / (os.cpu_count() or 1) * 100)
    import ctypes
    from ctypes import wintypes

    idle, kernel, user = wintypes.FILETIME(), wintypes.FILETIME(), wintypes.FILETIME()
    if not ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user)):
        raise OSError("GetSystemTimes failed")

    def val(ft: Any) -> int:
        return int((ft.dwHighDateTime << 32) | ft.dwLowDateTime)

    now = (val(idle), val(kernel) + val(user))
    prev = _cpu_last[-1] if _cpu_last else None
    _cpu_last[:] = [now]
    if prev is None:
        return 0.0
    busy_total = now[1] - prev[1]
    return round(max(0.0, min(100.0, (1 - (now[0] - prev[0]) / busy_total) * 100)), 1) if busy_total else 0.0


class TrainingService:
    def __init__(self, projects: ProjectService, jobs: Jobs, ai_python: Path | None, ai_dir: Path | None,
                 weights_dir: Path) -> None:
        self.projects = projects
        self.jobs = jobs
        self.ai_python = ai_python
        self.ai_dir = ai_dir
        self.weights_dir = weights_dir
        self._probe: dict[str, Any] | None = None
        self._probe_lock = threading.Lock()
        self._procs: dict[str, subprocess.Popen[str]] = {}
        self.tools: Any = None  # DatasetTools, set by the host (session-aware split)
        # B-17: None when the installed engine may be used, else why not (updating / outdated / damaged / failed)
        self.engine_gate: Callable[[], str | None] = lambda: None
        self._queue: list[dict[str, Any]] = []

    def use_engine(self, ai_python: Path, ai_dir: Path) -> None:
        """A freshly installed AI engine (BT-06.03.03): use it from now on and probe it again."""
        with self._probe_lock:
            self.ai_python, self.ai_dir, self._probe = ai_python, ai_dir, None
        threading.Thread(target=self.options, args=({},), name="ai-probe", daemon=True).start()

    def refresh_probe(self) -> None:
        """Pretrained weights changed (B-14): find which models have them again."""
        with self._probe_lock:
            self._probe = None
        threading.Thread(target=self.options, args=({},), name="ai-probe", daemon=True).start()

    # ------------------------------------------------------------------ engine processes

    def _available(self) -> bool:
        return bool(self.ai_python and self.ai_python.is_file() and self.ai_dir and self.ai_dir.is_dir())

    def _spawn(self, *args: str) -> subprocess.Popen[str]:
        if not self._available():
            raise JobFailed(TRAINING_UNAVAILABLE, "the AI engine is not installed")
        gate = self.engine_gate()
        if gate:  # B-17: never run an engine that is being replaced or does not match this app
            raise JobFailed(TRAINING_UNAVAILABLE, "the AI engine is being updated or does not match this app",
                            reason=f"engine_{gate}")
        assert self.ai_python and self.ai_dir
        env = {**os.environ, "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1"}
        flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
        return subprocess.Popen(  # noqa: S603 (fixed interpreter and module; arguments are paths we built)
            [str(self.ai_python), "-m", "biotensor_engine.cli", *args], cwd=self.ai_dir, env=env,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
            encoding="utf-8", creationflags=flags)

    @staticmethod
    def _events(proc: subprocess.Popen[str]) -> Any:
        assert proc.stdout
        for line in proc.stdout:
            if len(line) > MAX_EVENT_BYTES:
                continue
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if isinstance(event, dict) and isinstance(event.get("event"), str):
                yield event

    def _run_once(self, job: Job, *args: str) -> dict[str, Any]:
        """Runs a short engine command and returns its result event; failures become JobFailed."""
        proc = self._spawn(*args)
        self._procs[job.id] = proc
        job.on_cancel = proc.kill
        result: dict[str, Any] | None = None
        error: dict[str, Any] | None = None
        try:
            for ev in self._events(proc):
                if ev["event"] == "result":
                    result = ev
                elif ev["event"] == "error":
                    error = ev
            proc.wait(SHORT_JOB_TIMEOUT)
        finally:
            self._procs.pop(job.id, None)
        if result is not None:
            return result
        if error is not None:
            raise JobFailed(ENGINE_FAILED, str(error.get("message", ""))[:300], engine_code=error.get("code"))
        raise JobFailed(ENGINE_FAILED, "the AI engine stopped unexpectedly", engine_code="BT-ENG-3010")

    # ------------------------------------------------------------------ options (hardware + models)

    def options(self, _params: dict[str, Any]) -> dict[str, Any]:
        """Device, models and pretrained weights. Probing loads PyTorch once (a few seconds), then it is cached."""
        if not self._available():
            return {"available": False, "reason": "not_installed"}
        gate = self.engine_gate()
        if gate:  # B-17
            return {"available": False, "reason": f"engine_{gate}"}
        with self._probe_lock:
            if self._probe is None:
                job = Job("probe", "")
                try:
                    self._probe = self._run_once(job, "probe", "--weights-dir", str(self.weights_dir))
                except JobFailed as exc:
                    return {"available": False, "reason": "probe_failed", "error": exc.payload}
            probe = dict(self._probe)
        probe.pop("event", None)
        return {"available": True, **probe, "defaults": {**DEFAULTS, "batch_size": self._batch(probe)}}

    @staticmethod
    def _batch(probe: dict[str, Any]) -> int:
        if probe.get("device") == "cuda":
            vram = int(probe.get("vram_bytes") or 0)
            return 64 if vram >= 12 * 1024**3 else 32
        return 16

    # ------------------------------------------------------------------ training (BT-04.05)

    def start(self, params: dict[str, Any]) -> dict[str, Any]:
        current, _st = self.projects.require_writable()
        task = current.summary["task"]
        self.projects.require_writable(TASK_FEATURES[task])
        if params.get("version_id") is not None:
            self.projects.require_writable(VERSIONING_FEATURE)
        if any(params.get(k) is not None for k in ADVANCED_KEYS):
            self.projects.require_writable(ADVANCED_FEATURE)
        if self.jobs.running("train"):
            if params.get("queue") is True:  # BT-04.05.20: run after the current training
                self.projects.require_writable(QUEUE_FEATURE)
                return self._enqueue(current.path, params)
            raise app_error(TRAINING_RUNNING, "a training run is already in progress")
        if self.jobs.running("import"):
            raise app_error(DATASET_NOT_READY, "wait for the import to finish", reason="import_running")
        conn = current.conn
        shapes = task != "classification"
        split_by = params.get("split_by", "image")
        version_id = params.get("version_id")
        if split_by not in ("image", "session"):
            raise RpcError(INVALID_PARAMS, "split_by must be image or session")
        if version_id is not None and (not isinstance(version_id, int) or isinstance(version_id, bool)):
            raise RpcError(INVALID_PARAMS, "version_id must be an integer")
        names = dict(conn.execute("SELECT id, name FROM class WHERE deleted = 0").fetchall())
        fixed_split: dict[int, str] | None = None
        objects: dict[int, list[dict[str, Any]]] = {}
        snap: dict[str, Any] | None = None
        if version_id is not None:  # BT-04.03.18: train on a frozen dataset version
            snap_file = current.path / "versions" / f"{version_id}.json"
            if not conn.execute("SELECT 1 FROM dataset_version WHERE id = ?", (version_id,)).fetchone() \
                    or not snap_file.is_file():
                raise app_error(DATASET_NOT_READY, "the dataset version does not exist", reason="version")
            snap = json.loads(snap_file.read_text(encoding="utf-8"))
        if shapes:
            rows, objects = self._shape_rows(conn)
            if snap is not None:
                fixed_split = {it["image_id"]: it["split"] for it in snap["items"]}
                if any("objects" in it for it in snap["items"]):
                    # B-04: the shapes as they were when the version was saved, not as they are now
                    rows, objects = self._version_shapes(conn, snap, names)
                else:  # a version saved before B-04 kept only the split
                    rows = [r for r in rows if r[0] in fixed_split]
        elif snap is not None:
            by_name = {n.casefold(): i for i, n in names.items()}
            info = {r[0]: r[1:] for r in conn.execute("SELECT id, path, sha256 FROM image WHERE status = 'ok'")}
            rows, fixed_split = [], {}
            for it in snap["items"]:
                cid = by_name.get(str(it["class"]).casefold())
                if it["image_id"] in info and cid is not None:
                    rows.append((it["image_id"], *info[it["image_id"]], cid))
                    fixed_split[it["image_id"]] = it["split"]
        else:
            rows = conn.execute(
                "SELECT i.id, i.path, i.sha256, a.class_id FROM image i JOIN annotation a ON a.image_id = i.id "
                "JOIN class c ON c.id = a.class_id WHERE i.status = 'ok' AND a.kind = 'label' "
                "AND a.review != 'rejected' AND c.deleted = 0 "
                "AND NOT (a.origin = 'model' AND a.review = 'none') ORDER BY i.id").fetchall()
        by_class: dict[int, list[int]] = {}
        for image_id, _p, _s, class_id in rows:
            by_class.setdefault(class_id, []).append(image_id)
        images_of: dict[int, set[int]] = {}
        for image_id, objs in objects.items():
            for o in objs:
                images_of.setdefault(o["class_id"], set()).add(image_id)
        used = images_of if shapes else {c: set(ids) for c, ids in by_class.items()}
        small = [names[c] for c, ids in used.items() if len(ids) < MIN_PER_CLASS]
        # Classification learns to tell classes apart (engine: >= 2); Detection / Segmentation learn objects against
        # the background, so 1 class is enough. The task goes with the error so the message fits the Project.
        min_classes = 1 if shapes else 2
        if len(used) < min_classes:
            raise app_error(DATASET_NOT_READY,
                            "draw objects of at least 1 class" if shapes else "label images of at least 2 classes",
                            reason="classes", task=task, min_classes=min_classes, found=len(used))
        if small:
            raise app_error(DATASET_NOT_READY, "every class needs at least 3 labelled images", reason="per_class",
                            classes=small[:10], min_per_class=MIN_PER_CLASS, task=task)

        opts = self.options({})
        if not opts.get("available"):
            raise app_error(TRAINING_UNAVAILABLE, "the AI engine is not installed")
        arch_task = {a["name"]: a.get("task", "classification") for a in opts["architectures"]}
        default_arch = (opts.get("default_by_task") or {}).get(task) or opts["default_architecture"]
        config = {**DEFAULTS, **(SHAPE_DEFAULTS if shapes else {}), "device": "auto", "architecture": default_arch,
                  "batch_size": self._task_batch(opts, shapes), "optimizer": "adamw", "augment": {}}
        for key in ("architecture", "epochs", "batch_size", "learning_rate", "image_size", "device", "pretrained",
                    "optimizer", "augment", "patience"):
            if key in params:
                config[key] = params[key]
        if not isinstance(config["patience"], int) or isinstance(config["patience"], bool) \
                or not 1 <= config["patience"] <= 300:
            raise RpcError(INVALID_PARAMS, "patience must be an integer from 1 to 300")
        _check_config(config)
        if arch_task.get(config["architecture"]) != task:
            raise RpcError(INVALID_PARAMS, "unknown architecture for this project task")
        if config["pretrained"] and not opts["pretrained"].get(config["architecture"]):
            raise app_error(TRAINING_UNAVAILABLE, "the pretrained weights for this model are not installed",
                            reason="pretrained_missing")

        order = [c for (c,) in conn.execute("SELECT id FROM class WHERE deleted = 0 ORDER BY sort_order, id")
                 if c in used]
        index = {c: i for i, c in enumerate(order)}
        if fixed_split is not None:
            split = fixed_split
        elif split_by == "session" and self.tools is not None:
            from .dataset_tools import group_split

            split = group_split({r[0]: r[3] for r in rows}, self.tools.groups(current.path, conn), int(config["seed"]))
        else:
            split = stratified_split(by_class, int(config["seed"]))
        items = []
        for r in rows:
            item: dict[str, Any] = {"image_id": r[0], "path": r[1], "sha256": r[2], "split": split[r[0]]}
            if shapes:
                item["objects"] = [self._manifest_object(o, index[o["class_id"]]) for o in objects.get(r[0], [])
                                   if o["class_id"] in index]
            else:
                item["label"] = index[r[3]]
            items.append(item)
        if not any(i["split"] == "val" for i in items) or not any(i["split"] == "train" for i in items):
            raise app_error(DATASET_NOT_READY, "the split has no validation or training images", reason="split")
        manifest_sha = hashlib.sha256(json.dumps(
            [[i["sha256"], i.get("label", i.get("objects")), i["split"]] for i in items],
            separators=(",", ":")).encode()).hexdigest()
        classes = [{"id": index[c], "name": names[c], "project_class_id": c} for c in order]
        now = _now()
        with conn:
            if version_id is None:
                version_id = conn.execute(
                    "INSERT INTO dataset_version (name, split_seed, split_by, ratios, created_at, manifest_sha256) "
                    "VALUES (?, ?, ?, ?, ?, ?)",
                    (f"v{now}", config["seed"], split_by, json.dumps(RATIOS), now, manifest_sha)).lastrowid
                conn.executemany("INSERT INTO dataset_item (version_id, image_id, split) VALUES (?, ?, ?)",
                                 [(version_id, i["image_id"], i["split"]) for i in items])
            run_id = conn.execute(
                "INSERT INTO training_run (version_id, base_model, config, status, started_at) "
                "VALUES (?, ?, ?, 'running', ?)",
                (version_id, config["architecture"], json.dumps(config), now)).lastrowid
        run_dir = current.path / "runs" / str(run_id)
        run_dir.mkdir(parents=True, exist_ok=True)
        keys = ("path", "split", "objects") if shapes else ("path", "label", "split")
        manifest = {"task": task, "project_dir": str(current.path), "config": config, "classes": classes,
                    "items": [{k: i[k] for k in keys} for i in items]}
        (run_dir / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        (run_dir / "classes.json").write_text(json.dumps(classes, ensure_ascii=False), encoding="utf-8")
        (run_dir / "test_images.json").write_text(json.dumps([i["image_id"] for i in items if i["split"] == "test"]),
                                                  encoding="utf-8")
        counts = {s: sum(1 for i in items if i["split"] == s) for s in ("train", "val", "test")}
        job = self.jobs.start("train", str(current.path),
                              lambda j: self._train(j, current.path, run_id, run_dir, counts))
        log("training_started", run=run_id, images=len(items), classes=len(classes), arch=config["architecture"])
        return {"job_id": job.id, "run_id": run_id, "split": counts}

    @staticmethod
    def _task_batch(opts: dict[str, Any], shapes: bool) -> int:
        batch = int(opts["defaults"]["batch_size"])
        if not shapes:
            return batch
        return 8 if opts.get("device") == "cuda" and int(opts.get("vram_bytes") or 0) >= 12 * 1024**3 \
            else 4 if opts.get("device") == "cuda" else 2

    @staticmethod
    def _shape_rows(conn: sqlite3.Connection) -> tuple[list[tuple[Any, ...]], dict[int, list[dict[str, Any]]]]:
        """Images with at least one usable shape, and their shapes. Left out: rejected shapes and model
        suggestions nobody has checked yet (training on them would teach the model its own mistakes)."""
        objects: dict[int, list[dict[str, Any]]] = {}
        for image_id, cid, kind, geo, mask_path in conn.execute(
                "SELECT a.image_id, a.class_id, a.kind, a.geometry, a.mask_path FROM annotation a "
                "JOIN class c ON c.id = a.class_id JOIN image i ON i.id = a.image_id "
                "WHERE a.kind IN ('box', 'polygon', 'mask') AND a.review != 'rejected' AND c.deleted = 0 "
                "AND NOT (a.origin = 'model' AND a.review = 'none') "
                "AND i.status = 'ok' ORDER BY a.id"):
            objects.setdefault(image_id, []).append({"class_id": cid, "kind": kind, "geometry": geo,
                                                     "mask_path": mask_path})
        info = conn.execute("SELECT id, path, sha256 FROM image WHERE status = 'ok' ORDER BY id").fetchall()
        rows = [(r[0], r[1], r[2], primary_class(objects[r[0]])) for r in info if r[0] in objects]
        return rows, objects

    @staticmethod
    def _version_shapes(conn: sqlite3.Connection, snap: dict[str, Any],
                        names: dict[int, str]) -> tuple[list[tuple[Any, ...]], dict[int, list[dict[str, Any]]]]:
        """Images and shapes of a frozen version (dataset_tools.build_version) in _shape_rows' form. Classes are
        matched by name; an object whose class was deleted since is left out, as Classification does."""
        by_name = {n.casefold(): i for i, n in names.items()}
        info = {r[0]: r[1:] for r in conn.execute("SELECT id, path, sha256 FROM image WHERE status = 'ok'")}
        objects: dict[int, list[dict[str, Any]]] = {}
        for it in snap["items"]:
            if it["image_id"] not in info:
                continue
            for o in it.get("objects", []):
                cid = by_name.get(str(o["class"]).casefold())
                if cid is None:
                    continue
                geo = o.get("points") if o["kind"] == "polygon" else o.get("box")
                objects.setdefault(it["image_id"], []).append({
                    "class_id": cid, "kind": o["kind"], "geometry": json.dumps(geo) if geo is not None else None,
                    "mask_path": o.get("mask")})
        rows = [(i, *info[i], primary_class(objs)) for i, objs in sorted(objects.items())]
        return rows, objects

    @staticmethod
    def _manifest_object(o: dict[str, Any], label: int) -> dict[str, Any]:
        if o["kind"] == "box":
            return {"label": label, "box": json.loads(o["geometry"])}
        if o["kind"] == "polygon":
            return {"label": label, "polygon": json.loads(o["geometry"])}
        return {"label": label, "mask": o["mask_path"]}

    def _enqueue(self, folder: Path, params: dict[str, Any]) -> dict[str, Any]:
        queue = self._queue
        if len(queue) >= 10:
            raise app_error(TRAINING_RUNNING, "the training queue is full (10)")
        entry = {"id": max([q["id"] for q in queue], default=0) + 1, "project": str(folder),
                 "params": {k: v for k, v in params.items() if k != "queue"}, "queued_at": _now()}
        queue.append(entry)
        log("training_queued", position=len(queue))
        return {"queued": True, "queue_id": entry["id"], "position": len(queue)}

    def queue(self, _params: dict[str, Any]) -> dict[str, Any]:
        current = self.projects.require_open()
        return {"queue": [{"id": q["id"], "position": n + 1, "queued_at": q["queued_at"],
                           "architecture": q["params"].get("architecture"), "epochs": q["params"].get("epochs")}
                          for n, q in enumerate(self._queue)
                          if q["project"] == str(current.path)]}

    def unqueue(self, params: dict[str, Any]) -> dict[str, Any]:
        qid = params.get("id")
        queue = self._queue
        before = len(queue)
        queue[:] = [q for q in queue if q["id"] != qid]
        return {"removed": before - len(queue)}

    def _drain_queue(self) -> None:
        """Start the next queued run once the finished one has left the job list (own thread)."""
        for _ in range(100):
            if not self.jobs.running("train"):
                break
            time.sleep(0.1)
        self._next_in_queue()

    def _next_in_queue(self) -> None:
        queue = self._queue
        while queue:
            entry = queue.pop(0)
            try:
                current = self.projects.require_open()
            except RpcError:
                current = None
            if current is None or str(current.path) != entry["project"]:
                continue  # the project was closed: its queued runs are dropped
            try:
                self.start(entry["params"])
                return
            except RpcError as exc:
                log("training_queue_skipped", code=str((exc.data or {}).get("code", exc.code)))

    def resume(self, params: dict[str, Any]) -> dict[str, Any]:
        """Continue a stopped, failed or interrupted run from its last.pt (BT-04.05.18 / .23)."""
        current, _st = self.projects.require_writable()
        self.projects.require_writable(TASK_FEATURES[current.summary["task"]])
        run_id = params.get("run_id")
        if not isinstance(run_id, int) or isinstance(run_id, bool):
            raise RpcError(INVALID_PARAMS, "run_id must be an integer")
        if self.jobs.running("train"):
            raise app_error(TRAINING_RUNNING, "a training run is already in progress")
        conn = current.conn
        row = conn.execute("SELECT status FROM training_run WHERE id = ?", (run_id,)).fetchone()
        run_dir = current.path / "runs" / str(run_id)
        if row is None:
            raise app_error(MODEL_NOT_FOUND, "no such training run")
        if row[0] == "completed" or not (run_dir / "last.pt").is_file() or not (run_dir / "manifest.json").is_file():
            raise app_error(DATASET_NOT_READY, "this run cannot be resumed", reason="not_resumable")
        if not self.options({}).get("available"):
            raise app_error(TRAINING_UNAVAILABLE, "the AI engine is not installed")
        manifest = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
        manifest["resume_from"] = f"runs/{run_id}/last.pt"
        manifest["project_dir"] = str(current.path)
        (run_dir / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        with conn:
            conn.execute("UPDATE training_run SET status = 'running', error_code = NULL, ended_at = NULL "
                         "WHERE id = ?", (run_id,))
        counts = {s: sum(1 for i in manifest["items"] if i["split"] == s) for s in ("train", "val", "test")}
        job = self.jobs.start("train", str(current.path),
                              lambda j: self._train(j, current.path, run_id, run_dir, counts))
        log("training_resumed", run=run_id)
        return {"job_id": job.id, "run_id": run_id, "split": counts}

    def _train(self, job: Job, folder: Path, run_id: int, run_dir: Path, counts: dict[str, int]) -> Any:
        job.detail = {"run_id": run_id, "split": counts, "epochs": [], "phase": "starting"}
        conn = sqlite3.connect(folder / "project.db")
        conn.execute("PRAGMA busy_timeout = 5000")
        stop_file = run_dir / "STOP"
        stop_file.unlink(missing_ok=True)
        job.on_cancel = stop_file.touch
        status, error_code, result = "failed", "BT-ENG-3010", None
        error_message = "the AI engine stopped unexpectedly"
        proc: subprocess.Popen[str] | None = None
        sampling = threading.Event()

        def sample() -> None:  # BT-04.05.33-35: resource use while training
            while not sampling.wait(RESOURCE_INTERVAL):
                job.detail = {**job.detail, "resources": resource_sample()}

        try:
            proc = self._spawn("train", "--manifest", str(run_dir / "manifest.json"),
                               "--weights-dir", str(self.weights_dir))
            self._procs[job.id] = proc
            threading.Thread(target=sample, daemon=True, name=f"resources-{run_id}").start()
            for ev in self._events(proc):
                kind = ev["event"]
                if kind == "started":
                    hw = {k: ev.get(k) for k in ("device", "gpu", "vram_bytes", "cuda", "torch", "cpu_threads")}
                    job.detail = {**job.detail, "hardware": hw, "phase": "training",
                                  "batch_size": ev.get("batch_size"), "total_epochs": ev.get("epochs"),
                                  "resumed_from_epoch": ev.get("resumed_from_epoch")}
                    with conn:
                        conn.execute("UPDATE training_run SET hardware = ? WHERE id = ?", (json.dumps(hw), run_id))
                elif kind == "progress":
                    job.progress = float(ev.get("progress") or 0)
                    job.detail = {**job.detail, "epoch": ev.get("epoch"), "eta_seconds": ev.get("eta_seconds"),
                                  "phase": ev.get("phase", "train"), "vram_used_bytes": ev.get("vram_used_bytes")}
                elif kind == "oom":
                    job.detail = {**job.detail, "batch_size": ev.get("batch_size"), "oom": True}
                elif kind == "epoch":
                    e = int(ev["epoch"])
                    m = {k: float(v) for k, v in ev.items() if k.startswith(("train_", "val_"))
                         and isinstance(v, (int, float)) and not isinstance(v, bool)}
                    row = {"epoch": e, **m, "best": ev.get("best")}
                    job.detail = {**job.detail, "epochs": [*job.detail["epochs"], row]}
                    with conn:
                        conn.executemany("INSERT OR REPLACE INTO metric (run_id, epoch, split, name, value) "
                                         "VALUES (?, ?, ?, ?, ?)",
                                         [(run_id, e, k.split("_")[0], k.split("_", 1)[1], v) for k, v in m.items()])
                elif kind == "early_stop":
                    job.detail = {**job.detail, "early_stop_epoch": ev.get("epoch")}
                elif kind == "evaluated":
                    report = {k: v for k, v in ev.items() if k not in ("event", "split")}
                    with contextlib.suppress(OSError, ValueError, IndexError, TypeError):
                        test_ids = json.loads((run_dir / "test_images.json").read_text(encoding="utf-8"))
                        report["errors"] = [{**e, "image_id": test_ids[int(e["index"])]}
                                            for e in report.get("errors", [])]
                    (run_dir / "evaluation.json").write_text(json.dumps(report), encoding="utf-8")
                    job.detail = {**job.detail, "phase": "evaluating"}
                elif kind == "done":
                    result = ev
                elif kind == "error":
                    error_code = str(ev.get("code", "BT-ENG-3010"))
                    error_message = str(ev.get("message", ""))[:300]
            proc.wait()
            if result is not None:
                status, error_code = "completed", None
            elif job.cancel.is_set() and error_code in ("BT-ENG-3009", "BT-ENG-3010"):
                status = "cancelled"
        except JobFailed as exc:
            error_code, error_message = exc.payload["code"], exc.payload["message"]
        finally:
            sampling.set()
            self._procs.pop(job.id, None)
            if proc and proc.poll() is None:
                proc.kill()
            stop_file.unlink(missing_ok=True)
            try:
                with conn:
                    conn.execute("UPDATE training_run SET status = ?, error_code = ?, ended_at = ?, "
                                 "checkpoint_path = ? WHERE id = ?",
                                 (status, error_code, _now(), f"runs/{run_id}/best.pt" if result else None, run_id))
                    if result:
                        best_epoch = int(result["best_epoch"])
                        with contextlib.suppress(OSError, ValueError):
                            report = json.loads((run_dir / "evaluation.json").read_text(encoding="utf-8"))
                            conn.executemany(
                                "INSERT OR REPLACE INTO metric (run_id, epoch, split, name, value) "
                                "VALUES (?, ?, 'test', ?, ?)",
                                [(run_id, best_epoch, k, float(v)) for k, v in report.items()
                                 if k in TEST_METRICS and isinstance(v, (int, float))])
                        (run_dir / "input.json").write_text(json.dumps(result["input"]), encoding="utf-8")
                        conn.execute("UPDATE model_version SET is_best = 0")
                        conn.execute("INSERT INTO model_version (run_id, name, weights_path, sha256, is_best, "
                                     "created_at) VALUES (?, ?, ?, ?, 1, ?)",
                                     (run_id, f"run{run_id}-epoch{best_epoch}", f"runs/{run_id}/best.pt",
                                      result["sha256"], _now()))
            finally:
                conn.close()
        log("training_finished", run=run_id, status=status, code=error_code)
        if self._queue:
            threading.Thread(target=self._drain_queue, daemon=True, name="training-queue").start()
        if status == "failed":
            raise JobFailed(error_code or ENGINE_FAILED, error_message, run_id=run_id)
        if status == "cancelled":
            return None
        return {"run_id": run_id, "best_epoch": result["best_epoch"] if result else None,
                "stopped_by_user": bool(result and result.get("stopped_by_user"))}

    # ------------------------------------------------------------------ runs and evaluation (BT-04.06)

    def runs(self, _params: dict[str, Any]) -> dict[str, Any]:
        current = self.projects.require_open()
        conn = current.conn
        out = []
        running_ids = {(j.detail or {}).get("run_id") for j in self.jobs.running("train")}
        versions = {mid: n + 1 for n, (mid,) in enumerate(conn.execute("SELECT id FROM model_version ORDER BY id"))}
        for run_id, base, cfg, status, err, started, ended, hw, dv_id, dv_name in conn.execute(
                "SELECT r.id, r.base_model, r.config, r.status, r.error_code, r.started_at, r.ended_at, r.hardware, "
                "d.id, d.name FROM training_run r LEFT JOIN dataset_version d ON d.id = r.version_id "
                "ORDER BY r.id DESC LIMIT 50").fetchall():
            model = conn.execute("SELECT id, name, sha256, created_at FROM model_version WHERE run_id = ? "
                                 "ORDER BY id DESC LIMIT 1", (run_id,)).fetchone()
            test = dict(conn.execute("SELECT name, value FROM metric WHERE run_id = ? AND split = 'test'",
                                     (run_id,)).fetchall())
            if status == "running" and run_id not in running_ids:
                status = "interrupted"  # BT-04.05.23: the app or the engine stopped during this run
            resumable = status in ("cancelled", "failed", "interrupted") and \
                (current.path / "runs" / str(run_id) / "last.pt").is_file()
            out.append({"id": run_id, "architecture": base, "config": json.loads(cfg), "status": status,
                        "resumable": resumable, "test_map50": test.get("map50"),
                        "error_code": err, "started_at": started, "ended_at": ended,
                        "hardware": json.loads(hw) if hw else None,
                        "model": {"id": model[0], "name": model[1], "version": versions.get(model[0]),
                                  "sha256": (model[2] or "")[:12], "created_at": model[3]} if model else None,
                        "dataset_version": {"id": dv_id, "name": dv_name} if dv_id is not None else None,
                        "test_metrics": {k: v for k, v in test.items() if isinstance(v, (int, float))},
                        "test_accuracy": test.get("accuracy")})
        running = self.jobs.running("train")
        return {"runs": out, "running_job": running[0].id if running else None}

    def run_detail(self, params: dict[str, Any]) -> dict[str, Any]:
        current = self.projects.require_open()
        run_id = params.get("run_id")
        if not isinstance(run_id, int) or isinstance(run_id, bool):
            raise RpcError(INVALID_PARAMS, "run_id must be an integer")
        conn = current.conn
        if not conn.execute("SELECT 1 FROM training_run WHERE id = ?", (run_id,)).fetchone():
            raise app_error(MODEL_NOT_FOUND, "no such training run")
        epochs: dict[int, dict[str, float]] = {}
        for epoch, split, name, value in conn.execute(
                "SELECT epoch, split, name, value FROM metric WHERE run_id = ? AND split != 'test' ORDER BY epoch",
                (run_id,)):
            epochs.setdefault(epoch, {"epoch": epoch})[f"{split}_{name}"] = value
        run_dir = current.path / "runs" / str(run_id)
        evaluation = classes = None
        with contextlib.suppress(OSError, ValueError):
            evaluation = json.loads((run_dir / "evaluation.json").read_text(encoding="utf-8"))
        with contextlib.suppress(OSError, ValueError):
            classes = [{"id": c["id"], "name": c["name"]}
                       for c in json.loads((run_dir / "classes.json").read_text(encoding="utf-8"))]
        split = dict(conn.execute(
            "SELECT d.split, COUNT(*) FROM dataset_item d JOIN training_run r ON r.version_id = d.version_id "
            "WHERE r.id = ? GROUP BY d.split", (run_id,)).fetchall())
        return {"run_id": run_id, "epochs": list(epochs.values()), "evaluation": evaluation, "classes": classes,
                "split": split}

    def stop(self, _params: dict[str, Any]) -> dict[str, Any]:
        running = self.jobs.running("train")
        for job in running:
            self.jobs.cancel({"id": job.id})
        return {"stopping": bool(running)}

    # ------------------------------------------------------------------ export (BT-05.01.01) and test prediction

    def _model(self, model_id: Any) -> tuple[Any, ...]:
        current = self.projects.require_open()
        if not isinstance(model_id, int) or isinstance(model_id, bool):
            raise RpcError(INVALID_PARAMS, "model_id must be an integer")
        row = current.conn.execute(
            "SELECT m.id, m.run_id, m.weights_path, r.base_model FROM model_version m "
            "JOIN training_run r ON r.id = m.run_id WHERE m.id = ?", (model_id,)).fetchone()
        if row is None:
            raise app_error(MODEL_NOT_FOUND, "no such model")
        return row

    def export(self, params: dict[str, Any]) -> dict[str, Any]:
        current, _st = self.projects.require_writable(EXPORT_FEATURE)
        model_id, run_id, weights, arch = self._model(params.get("model_id"))
        run_dir = current.path / "runs" / str(run_id)
        try:
            classes = [{"id": c["id"], "name": c["name"]}
                       for c in json.loads((run_dir / "classes.json").read_text(encoding="utf-8"))]
            input_cfg = json.loads((run_dir / "input.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise app_error(MODEL_NOT_FOUND, "the model files of this run are missing") from None
        slug = _SLUG.sub("-", current.summary["name"]).strip("-._")[:32] or "model"
        name = f"{slug}-model{model_id}-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S')}"
        checkpoint = inside(current.path, weights)
        if checkpoint is None:
            raise app_error(MODEL_NOT_FOUND, "the model files of this run are missing")
        request = {"checkpoint": str(checkpoint), "output_dir": str(current.path / "exports"),
                   "name": name, "task": current.summary["task"], "architecture": arch, "classes": classes,
                   "input": input_cfg}
        req_file = run_dir / f"export-{name}.json"
        req_file.write_text(json.dumps(request, ensure_ascii=False), encoding="utf-8")
        (current.path / "exports").mkdir(exist_ok=True)

        def work(job: Job) -> dict[str, Any]:
            try:
                res = self._run_once(job, "export", "--request", str(req_file))
            finally:
                req_file.unlink(missing_ok=True)
            report = res.get("report") or {}
            log("model_exported", model=model_id, status=report.get("status"))
            return {"name": res.get("artifact"), "status": report.get("status"),
                    "format": "biotensor-native", "checks": report.get("checks")}

        job = self.jobs.start("export", str(current.path), work)
        return {"job_id": job.id, "name": name}

    def exports(self, _params: dict[str, Any]) -> dict[str, Any]:
        current = self.projects.require_open()
        out = []
        folder = current.path / "exports"
        if folder.is_dir():
            for d in sorted(folder.iterdir(), key=lambda p: p.name, reverse=True):
                desc = d / "native.json"
                if d.is_dir() and desc.is_file() and desc.stat().st_size < 1024 * 1024:
                    with contextlib.suppress(OSError, ValueError):
                        info = json.loads(desc.read_text(encoding="utf-8"))
                        arch = info.get("architecture")
                        arch_name = arch.get("name") if isinstance(arch, dict) else arch
                        out.append({"name": d.name, "task": info.get("task"), "architecture": arch_name,
                                    "classes": [c.get("name") for c in info.get("classes", [])][:100],
                                    "created_at": info.get("created_at") or info.get("exported_at"),
                                    "speed": self._speed_of(d)})
        return {"exports": out}

    @staticmethod
    def _speed_of(folder: Path) -> dict[str, Any] | None:
        f = folder / "speed.json"
        if not f.is_file() or f.stat().st_size > 64 * 1024:
            return None
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return data if isinstance(data, dict) else None

    def export_path(self, params: dict[str, Any]) -> dict[str, Any]:
        """Folder of an export, for the desktop main process (Show in folder); never sent to the page."""
        current = self.projects.require_open()
        name = params.get("name")
        if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", name):
            raise RpcError(INVALID_PARAMS, "invalid export name")
        path = current.path / "exports" / name
        if not (path / "native.json").is_file():
            raise app_error(MODEL_NOT_FOUND, "no such export")
        return {"path": str(path)}

    def package(self, params: dict[str, Any]) -> dict[str, Any]:
        """B-03: a Vision Runtime package from a verified native export: ONNX FP32 (checked against the native
        model on pictures of this Project; nothing is saved when it differs), then the .btpkg (unsigned), then
        the same checks Vision Runtime runs. Asking again reuses what was already made."""
        if set(params) - {"name"}:
            raise RpcError(INVALID_PARAMS, "only `name` is accepted")
        current, st = self.projects.require_writable(PACKAGE_FEATURE)
        native = Path(self.export_path({"name": params.get("name")})["path"])
        edition = st.edition if st.edition in PACKAGE_EDITIONS else None
        if edition is None:
            raise app_error(PACKAGE_NOT_AVAILABLE, "this edition cannot be written into a model package yet",
                            reason="edition", edition=st.edition)
        if self.jobs.running("package") or self.jobs.running("train"):
            raise app_error(TRAINING_RUNNING, "wait for the running training or package to finish")
        rows = current.conn.execute("SELECT path FROM image WHERE status = 'ok' ORDER BY id").fetchall()
        step = max(1, len(rows) // PACKAGE_REFERENCE_PICTURES)
        pictures = [p for p in (inside(current.path, r[0]) for r in rows[::step][:PACKAGE_REFERENCE_PICTURES]) if p]
        if not pictures:
            raise app_error(DATASET_NOT_READY, "the Project has no pictures to check the converted model with",
                            reason="no_pictures")
        package = native / f"{native.name}-{PACKAGE_VARIANT}.btpkg"
        variant = native / "converted" / PACKAGE_VARIANT
        name = current.summary["name"]

        def request(kind: str, body: dict[str, Any]) -> Path:
            f = native.parent / f".{kind}-{secrets.token_hex(8)}.json"
            f.write_text(json.dumps(body, ensure_ascii=False), encoding="utf-8")
            return f

        def work(job: Job) -> dict[str, Any] | None:
            consistency: dict[str, Any] | None = None
            if not variant.is_dir():  # the engine publishes a converted model only when it passed its checks
                job.detail = {"step": "convert"}
                f = request("convert", {"artifact": str(native), "target": "onnx", "precision": "fp32",
                                        "device": "cpu", "opset": 17, "reference": [str(p) for p in pictures]})
                try:
                    res = self._run_once(job, "convert", "--request", str(f))
                finally:
                    f.unlink(missing_ok=True)
                if job.cancel.is_set():
                    return None
                checks = (res.get("report") or {}).get("checks") or []
                consistency = {"passed": sum(1 for c in checks if c.get("passed")), "checks": len(checks),
                               "pictures": len(pictures)}
            job.progress = 0.6
            if not package.is_file():
                job.detail = {"step": "package"}
                f = request("package", {"artifact": str(native), "variants": [PACKAGE_VARIANT],
                                        "output_dir": str(native), "file_name": package.stem, "name": name,
                                        "version": "1.0.0", "edition": edition, "include_examples": False,
                                        "commercial_use": PACKAGE_COMMERCIAL_USE.get(edition),
                                        "signing_key": None})
                try:
                    self._run_once(job, "package", "--request", str(f))
                finally:
                    f.unlink(missing_ok=True)
                if job.cancel.is_set():
                    return None
            job.progress = 0.9
            job.detail = {"step": "verify"}
            try:
                verified = self._run_once(job, "verify", "--package", str(package))
            except JobFailed:
                package.unlink(missing_ok=True)  # never leave a package Vision Runtime would refuse
                raise
            log("model_packaged", export=native.name, signed=bool(verified.get("signature")))
            return {"package": package.name, "bytes": package.stat().st_size, "format": "btpkg",
                    "models": verified.get("models"), "signature": verified.get("signature"),
                    "consistency": consistency, "files_checked": verified.get("files_checked")}

        job = self.jobs.start("package", str(current.path), work)
        return {"job_id": job.id, "package": package.name}

    def predict(self, params: dict[str, Any]) -> dict[str, Any]:
        camera = params.get("camera", False)
        if not isinstance(camera, bool):
            raise RpcError(INVALID_PARAMS, "camera must be true or false")
        # B-08: a frame of the live camera test (sent by the app's main process) needs forge.eval.live_camera
        current = self.projects.require_feature(LIVE_CAMERA_FEATURE) if camera else self.projects.require_open()
        artifact = Path(self.export_path({"name": params.get("name")})["path"])
        image = params.get("image")
        if not isinstance(image, str) or not Path(image).is_absolute() or not Path(image).is_file():
            raise RpcError(INVALID_PARAMS, "image must be an existing file")
        job = self.jobs.start("predict", str(current.path),
                              lambda j: self._run_once(j, "predict", "--artifact", str(artifact), "--image", image))
        return {"job_id": job.id}

    # ------------------------------------------------------------------ batch prediction (BT-04.04.12, BT-04.06.11)

    def label_images(self, job: Job, workdir: Path, artifact: Path, items: list[dict[str, Any]],
                     threshold: float, share: float = 0.95) -> list[dict[str, Any]] | None:
        """Runs the engine `label` command on pictures; returns one result per picture, None when cancelled."""
        return self._label(job, workdir, items, share, "label", "--artifact", str(artifact),
                           "--threshold", str(threshold))

    def coco_label_images(self, job: Job, workdir: Path, weights: Path, sha256: str, mapping: dict[str, str],
                          items: list[dict[str, Any]], threshold: float,
                          share: float = 0.95) -> list[dict[str, Any]] | None:
        """BT-04.04.12 Runs the ready-made COCO detector (engine `coco-label`) for the matched Classes."""
        workdir.mkdir(parents=True, exist_ok=True)
        mp = workdir / f"label-{job.id}-map.json"
        mp.write_text(json.dumps(mapping), encoding="utf-8")
        try:
            return self._label(job, workdir, items, share, "coco-label", "--weights", str(weights),
                               "--sha256", sha256, "--map", str(mp), "--threshold", str(threshold))
        finally:
            with contextlib.suppress(OSError):
                mp.unlink(missing_ok=True)

    def _label(self, job: Job, workdir: Path, items: list[dict[str, Any]], share: float,
               *args: str) -> list[dict[str, Any]] | None:
        workdir.mkdir(parents=True, exist_ok=True)
        lst, out = workdir / f"label-{job.id}.json", workdir / f"label-{job.id}-out.json"
        lst.write_text(json.dumps(items), encoding="utf-8")
        try:
            proc = self._spawn(*args, "--list", str(lst), "--out", str(out))
            self._procs[job.id] = proc
            job.on_cancel = proc.kill
            error: dict[str, Any] | None = None
            try:
                for ev in self._events(proc):
                    if ev.get("event") == "progress" and isinstance(ev.get("total"), int) and ev["total"] > 0:
                        job.detail = {**(job.detail or {}), "done": ev.get("done"), "total": ev["total"]}
                        job.progress = min(share, share * float(ev.get("done", 0)) / ev["total"])
                    elif ev.get("event") == "error":
                        error = ev
                proc.wait(LABEL_TIMEOUT)
            finally:
                self._procs.pop(job.id, None)
            if job.cancel.is_set():
                return None
            if error is not None or not out.is_file():
                msg = str((error or {}).get("message", "the AI engine stopped unexpectedly"))[:300]
                raise JobFailed(ENGINE_FAILED, msg, engine_code=(error or {}).get("code"))
            results = json.loads(out.read_text(encoding="utf-8")).get("results", [])
            return results if isinstance(results, list) else []
        finally:
            for f in (lst, out):
                with contextlib.suppress(OSError):
                    f.unlink(missing_ok=True)

    def speed(self, params: dict[str, Any]) -> dict[str, Any]:
        """BT-04.06.13 Inference speed of an exported model (batch 1) on this computer."""
        current = self.projects.require_open()
        name = params.get("name")
        artifact = Path(self.export_path({"name": name})["path"])
        device = params.get("device", "auto")
        if device not in ("auto", "cpu", "cuda"):
            raise RpcError(INVALID_PARAMS, "device must be auto, cpu or cuda")
        if self.jobs.running("speed"):
            raise app_error(TRAINING_RUNNING, "a speed test is already running", reason="speed")

        def work(j: Job) -> dict[str, Any]:
            res = self._run_once(j, "speed", "--artifact", str(artifact), "--device", device)
            res.pop("event", None)
            res["measured_at"] = _now()
            with contextlib.suppress(OSError):
                (artifact / "speed.json").write_text(json.dumps(res), encoding="utf-8")
            return res

        return {"job_id": self.jobs.start("speed", str(current.path), work).id}

    def predict_video(self, params: dict[str, Any]) -> dict[str, Any]:
        """BT-04.06.11 Test a model on a video: evenly spaced frames, results per frame and a summary."""
        current = self.projects.require_open()
        artifact = Path(self.export_path({"name": params.get("name")})["path"])
        video = params.get("video")
        if not isinstance(video, str) or not Path(video).is_absolute() or not Path(video).is_file() \
                or Path(video).suffix.lower() not in VIDEO_SUFFIXES:
            raise RpcError(INVALID_PARAMS, "video must be an existing video file")
        frames = params.get("frames", 30)
        if not isinstance(frames, int) or isinstance(frames, bool) or not 1 <= frames <= MAX_VIDEO_FRAMES:
            raise RpcError(INVALID_PARAMS, f"frames must be 1-{MAX_VIDEO_FRAMES}")
        threshold = params.get("threshold", 0.5)
        if not isinstance(threshold, (int, float)) or isinstance(threshold, bool) or not 0.05 <= threshold <= 0.99:
            raise RpcError(INVALID_PARAMS, "threshold must be 0.05-0.99")
        # Optional: only the first N seconds (the preview clip the app plays back with the results on it).
        seconds = params.get("seconds")
        if seconds is not None and (not isinstance(seconds, int) or isinstance(seconds, bool)
                                    or not 1 <= seconds <= MAX_VIDEO_SECONDS):
            raise RpcError(INVALID_PARAMS, f"seconds must be 1-{MAX_VIDEO_SECONDS}")
        folder = current.path

        def work(j: Job) -> dict[str, Any] | None:
            import cv2

            # the tested frames stay as the preview (bt-image://preview/<job>/<index>)
            tmp = self._preview_dir(folder, j.id)
            tmp.mkdir(parents=True, exist_ok=True)
            done = False
            try:
                cap = cv2.VideoCapture(video)
                try:
                    if not cap.isOpened():
                        raise JobFailed(VIDEO_UNREADABLE, "the video cannot be read")
                    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
                    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
                    if total <= 0:
                        raise JobFailed(VIDEO_UNREADABLE, "the video has no frames")
                    span = min(total, max(1, int(seconds * fps))) if seconds else total
                    picks = sorted({int(i * span / frames) for i in range(frames)})
                    items = []
                    for n, index in enumerate(picks):
                        if j.cancel.is_set():
                            return None
                        cap.set(cv2.CAP_PROP_POS_FRAMES, index)
                        ok, frame = cap.read()
                        if not ok:
                            continue
                        f = tmp / f"{n:05d}.jpg"
                        if write_jpeg(f, frame, 92):
                            items.append({"id": n, "path": str(f), "frame": index,
                                          "time_s": round(index / fps, 2)})
                        j.progress = 0.2 * (n + 1) / len(picks)
                finally:
                    cap.release()
                if not items:
                    raise JobFailed(VIDEO_UNREADABLE, "no frame could be read")
                j.detail = {"phase": "predicting", "total": len(items)}
                results = self.label_images(j, tmp, artifact, [{"id": i["id"], "path": i["path"]} for i in items],
                                            float(threshold))
                if results is None:
                    return None
                by_id = {r.get("id"): r for r in results if isinstance(r, dict)}
                out_frames, counts = [], {}
                for it in items:
                    r = by_id.get(it["id"], {})
                    entry: dict[str, Any] = {"frame": it["frame"], "time_s": it["time_s"], "index": it["id"]}
                    if "objects" in r:
                        objs = []
                        for k, o in enumerate(r["objects"][:50]):
                            obj = {"class": o.get("class"), "score": o.get("score"), "box": o.get("box")}
                            if k < FRAME_MASKS and isinstance(o.get("mask"), dict):
                                obj["mask"] = o["mask"]  # the engine's own mask in frame pixels, never a box
                            objs.append(obj)
                        entry["objects"] = objs
                        for o in objs:
                            counts[str(o["class"])] = counts.get(str(o["class"]), 0) + 1
                    elif "label" in r:
                        entry["label"] = r["label"]
                        counts[str(r["label"].get("class"))] = counts.get(str(r["label"].get("class")), 0) + 1
                    elif "error" in r:
                        entry["error"] = r["error"]
                    out_frames.append(entry)
                done = True
                self._prune_previews(folder, j.id)
                return {"video": Path(video).name, "fps": round(fps, 2), "total_frames": total,
                        "frames": out_frames, "counts": counts, "threshold": threshold,
                        "seconds": seconds}
            finally:
                if not done:  # failed or cancelled: nothing to show
                    shutil.rmtree(tmp, ignore_errors=True)

        return {"job_id": self.jobs.start("predict_video", str(folder), work).id}

    # ------------------------------------------------------------------ video test frames (BT-04.06.11)

    @staticmethod
    def _preview_dir(folder: Path, job_id: str) -> Path:
        return folder / "cache" / "preview" / job_id

    @staticmethod
    def _prune_previews(folder: Path, keep: str) -> None:
        """Keeps the newest PREVIEW_KEEP test previews (always ``keep``) and removes the rest."""
        root = folder / "cache" / "preview"
        if not root.is_dir():
            return
        dirs = [d for d in root.iterdir() if d.is_dir() and d.name != keep]
        dirs.sort(key=lambda d: d.stat().st_mtime, reverse=True)
        for d in dirs[PREVIEW_KEEP - 1:]:
            shutil.rmtree(d, ignore_errors=True)

    def preview_file(self, params: dict[str, Any]) -> dict[str, Any]:
        """Path of one tested video frame, for the main process (bt-image://preview/...); never sent to the page."""
        current = self.projects.require_open()
        job_id, index = params.get("job_id"), params.get("index")
        if not isinstance(job_id, str) or not _JOB_ID.fullmatch(job_id):
            raise RpcError(INVALID_PARAMS, "invalid job_id")
        if not isinstance(index, int) or isinstance(index, bool) or not 0 <= index < MAX_VIDEO_FRAMES:
            raise RpcError(INVALID_PARAMS, f"index must be 0-{MAX_VIDEO_FRAMES - 1}")
        f = self._preview_dir(current.path, job_id) / f"{index:05d}.jpg"
        if not f.is_file():
            raise RpcError(INVALID_PARAMS, "no such preview")
        return {"path": str(f)}

    def shutdown(self) -> None:
        for proc in list(self._procs.values()):
            with contextlib.suppress(OSError):
                proc.kill()

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        return {"train.options": self.options, "train.start": self.start, "train.stop": self.stop,
                "train.resume": self.resume, "train.queue": self.queue, "train.unqueue": self.unqueue,
                "train.runs": self.runs, "train.run": self.run_detail, "export.run": self.export,
                "export.package": self.package, "export.list": self.exports, "export.path": self.export_path,
                "export.predict": self.predict,
                "export.speed": self.speed, "export.predictVideo": self.predict_video,
                "export.previewFile": self.preview_file}
