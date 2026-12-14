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
import sqlite3
import subprocess
import sys
import threading
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .jobs import Job, JobFailed, Jobs
from .project_service import TASK_FEATURES, ProjectService
from .rpc import INVALID_PARAMS, RpcError, app_error, log

TRAINING_UNAVAILABLE = "BT-ENG-2201"
DATASET_NOT_READY = "BT-ENG-2202"
TRAINING_RUNNING = "BT-ENG-2203"
MODEL_NOT_FOUND = "BT-ENG-2204"
ENGINE_FAILED = "BT-ENG-2205"

EXPORT_FEATURE = "forge.export.native"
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


_RANGES = {"epochs": (1, 300), "batch_size": (1, 512), "image_size": (64, 640)}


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

    def use_engine(self, ai_python: Path, ai_dir: Path) -> None:
        """A freshly installed AI engine (BT-06.03.03): use it from now on and probe it again."""
        with self._probe_lock:
            self.ai_python, self.ai_dir, self._probe = ai_python, ai_dir, None
        threading.Thread(target=self.options, args=({},), name="ai-probe", daemon=True).start()

    # ------------------------------------------------------------------ engine processes

    def _available(self) -> bool:
        return bool(self.ai_python and self.ai_python.is_file() and self.ai_dir and self.ai_dir.is_dir())

    def _spawn(self, *args: str) -> subprocess.Popen[str]:
        if not self._available():
            raise JobFailed(TRAINING_UNAVAILABLE, "the AI engine is not installed")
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
        if task != "classification":
            raise app_error(DATASET_NOT_READY, "training for this project task is not available yet", reason="task")
        if self.jobs.running("train"):
            raise app_error(TRAINING_RUNNING, "a training run is already in progress")
        if self.jobs.running("import"):
            raise app_error(DATASET_NOT_READY, "wait for the import to finish", reason="import_running")
        conn = current.conn
        split_by = params.get("split_by", "image")
        version_id = params.get("version_id")
        if split_by not in ("image", "session"):
            raise RpcError(INVALID_PARAMS, "split_by must be image or session")
        if version_id is not None and (not isinstance(version_id, int) or isinstance(version_id, bool)):
            raise RpcError(INVALID_PARAMS, "version_id must be an integer")
        names = dict(conn.execute("SELECT id, name FROM class WHERE deleted = 0").fetchall())
        fixed_split: dict[int, str] | None = None
        if version_id is not None:  # BT-04.03.18: train on a frozen dataset version
            snap_file = current.path / "versions" / f"{version_id}.json"
            if not conn.execute("SELECT 1 FROM dataset_version WHERE id = ?", (version_id,)).fetchone() \
                    or not snap_file.is_file():
                raise app_error(DATASET_NOT_READY, "the dataset version does not exist", reason="version")
            snap = json.loads(snap_file.read_text(encoding="utf-8"))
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
                "JOIN class c ON c.id = a.class_id WHERE i.status = 'ok' AND a.kind = 'label' AND c.deleted = 0 "
                "ORDER BY i.id").fetchall()
        by_class: dict[int, list[int]] = {}
        for image_id, _p, _s, class_id in rows:
            by_class.setdefault(class_id, []).append(image_id)
        small = [names[c] for c, ids in by_class.items() if len(ids) < MIN_PER_CLASS]
        if len(by_class) < 2:
            raise app_error(DATASET_NOT_READY, "label images of at least 2 classes", reason="classes")
        if small:
            raise app_error(DATASET_NOT_READY, "every class needs at least 3 labelled images", reason="per_class",
                            classes=small[:10], min_per_class=MIN_PER_CLASS)

        opts = self.options({})
        if not opts.get("available"):
            raise app_error(TRAINING_UNAVAILABLE, "the AI engine is not installed")
        config = {**DEFAULTS, "batch_size": opts["defaults"]["batch_size"], "device": "auto",
                  "architecture": opts["default_architecture"]}
        for key in ("architecture", "epochs", "batch_size", "learning_rate", "image_size", "device", "pretrained"):
            if key in params:
                config[key] = params[key]
        _check_config(config)
        if config["architecture"] not in {a["name"] for a in opts["architectures"]}:
            raise RpcError(INVALID_PARAMS, "unknown architecture")
        if config["pretrained"] and not opts["pretrained"].get(config["architecture"]):
            raise app_error(TRAINING_UNAVAILABLE, "the pretrained weights for this model are not installed",
                            reason="pretrained_missing")

        order = [c for (c,) in conn.execute("SELECT id FROM class WHERE deleted = 0 ORDER BY sort_order, id")
                 if c in by_class]
        index = {c: i for i, c in enumerate(order)}
        if fixed_split is not None:
            split = fixed_split
        elif split_by == "session" and self.tools is not None:
            from .dataset_tools import group_split

            split = group_split({r[0]: r[3] for r in rows}, self.tools.groups(current.path, conn), int(config["seed"]))
        else:
            split = stratified_split(by_class, int(config["seed"]))
        items = [{"image_id": r[0], "path": r[1], "sha256": r[2], "label": index[r[3]], "split": split[r[0]]}
                 for r in rows]
        if not any(i["split"] == "val" for i in items) or not any(i["split"] == "train" for i in items):
            raise app_error(DATASET_NOT_READY, "the split has no validation or training images", reason="split")
        manifest_sha = hashlib.sha256(json.dumps(
            [[i["sha256"], i["label"], i["split"]] for i in items], separators=(",", ":")).encode()).hexdigest()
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
        manifest = {"task": task, "project_dir": str(current.path), "config": config, "classes": classes,
                    "items": [{k: i[k] for k in ("path", "label", "split")} for i in items]}
        (run_dir / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        (run_dir / "classes.json").write_text(json.dumps(classes, ensure_ascii=False), encoding="utf-8")
        counts = {s: sum(1 for i in items if i["split"] == s) for s in ("train", "val", "test")}
        job = self.jobs.start("train", str(current.path),
                              lambda j: self._train(j, current.path, run_id, run_dir, counts))
        log("training_started", run=run_id, images=len(items), classes=len(classes), arch=config["architecture"])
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
        try:
            proc = self._spawn("train", "--manifest", str(run_dir / "manifest.json"),
                               "--weights-dir", str(self.weights_dir))
            self._procs[job.id] = proc
            for ev in self._events(proc):
                kind = ev["event"]
                if kind == "started":
                    hw = {k: ev.get(k) for k in ("device", "gpu", "vram_bytes", "cuda", "torch", "cpu_threads")}
                    job.detail = {**job.detail, "hardware": hw, "phase": "training",
                                  "batch_size": ev.get("batch_size"), "total_epochs": ev.get("epochs")}
                    with conn:
                        conn.execute("UPDATE training_run SET hardware = ? WHERE id = ?", (json.dumps(hw), run_id))
                elif kind == "progress":
                    job.progress = float(ev.get("progress") or 0)
                    job.detail = {**job.detail, "epoch": ev.get("epoch"), "eta_seconds": ev.get("eta_seconds"),
                                  "phase": ev.get("phase", "train")}
                elif kind == "oom":
                    job.detail = {**job.detail, "batch_size": ev.get("batch_size"), "oom": True}
                elif kind == "epoch":
                    e = int(ev["epoch"])
                    m = {k: float(ev[k]) for k in ("train_loss", "train_accuracy", "val_loss", "val_accuracy")}
                    row = {"epoch": e, **m, "best": ev.get("best")}
                    job.detail = {**job.detail, "epochs": [*job.detail["epochs"], row]}
                    with conn:
                        conn.executemany("INSERT OR REPLACE INTO metric (run_id, epoch, split, name, value) "
                                         "VALUES (?, ?, ?, ?, ?)",
                                         [(run_id, e, k.split("_")[0], k.split("_", 1)[1], v) for k, v in m.items()])
                elif kind == "early_stop":
                    job.detail = {**job.detail, "early_stop_epoch": ev.get("epoch")}
                elif kind == "evaluated":
                    report = {k: ev[k] for k in ("images", "accuracy", "macro_precision", "macro_recall", "macro_f1",
                                                 "per_class", "confusion")}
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
                                [(run_id, best_epoch, k, float(report[k]))
                                 for k in ("accuracy", "macro_precision", "macro_recall", "macro_f1")])
                        (run_dir / "input.json").write_text(json.dumps(result["input"]), encoding="utf-8")
                        conn.execute("UPDATE model_version SET is_best = 0")
                        conn.execute("INSERT INTO model_version (run_id, name, weights_path, sha256, is_best, "
                                     "created_at) VALUES (?, ?, ?, ?, 1, ?)",
                                     (run_id, f"run{run_id}-epoch{best_epoch}", f"runs/{run_id}/best.pt",
                                      result["sha256"], _now()))
            finally:
                conn.close()
        log("training_finished", run=run_id, status=status, code=error_code)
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
        for run_id, base, cfg, status, err, started, ended, hw in conn.execute(
                "SELECT id, base_model, config, status, error_code, started_at, ended_at, hardware FROM training_run "
                "ORDER BY id DESC LIMIT 50").fetchall():
            model = conn.execute("SELECT id, name FROM model_version WHERE run_id = ? ORDER BY id DESC LIMIT 1",
                                 (run_id,)).fetchone()
            test = dict(conn.execute("SELECT name, value FROM metric WHERE run_id = ? AND split = 'test'",
                                     (run_id,)).fetchall())
            out.append({"id": run_id, "architecture": base, "config": json.loads(cfg), "status": status,
                        "error_code": err, "started_at": started, "ended_at": ended,
                        "hardware": json.loads(hw) if hw else None,
                        "model": {"id": model[0], "name": model[1]} if model else None,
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
        request = {"checkpoint": str(current.path / weights), "output_dir": str(current.path / "exports"),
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
                                    "created_at": info.get("created_at") or info.get("exported_at")})
        return {"exports": out}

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

    def predict(self, params: dict[str, Any]) -> dict[str, Any]:
        current = self.projects.require_open()
        artifact = Path(self.export_path({"name": params.get("name")})["path"])
        image = params.get("image")
        if not isinstance(image, str) or not Path(image).is_absolute() or not Path(image).is_file():
            raise RpcError(INVALID_PARAMS, "image must be an existing file")
        job = self.jobs.start("predict", str(current.path),
                              lambda j: self._run_once(j, "predict", "--artifact", str(artifact), "--image", image))
        return {"job_id": job.id}

    def shutdown(self) -> None:
        for proc in list(self._procs.values()):
            with contextlib.suppress(OSError):
                proc.kill()

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        return {"train.options": self.options, "train.start": self.start, "train.stop": self.stop,
                "train.runs": self.runs, "train.run": self.run_detail, "export.run": self.export,
                "export.list": self.exports, "export.path": self.export_path, "export.predict": self.predict}
