"""BT-04.04.12 / .14 / .15 Auto Label and model-assisted labelling.

An exported model of this project suggests labels (classification) or boxes / masks (detection, segmentation)
for pictures. Every suggestion is stored with origin "model", its confidence and review "none", so the person
accepts or rejects it in Annotation Review (BT-04.04.16). Manual annotations are never replaced.
Pictures stay on this computer: the engine runs locally (no upload).
"""

from __future__ import annotations

import contextlib
import json
import sqlite3
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .dataset import DatasetService
from .jobs import Job, Jobs
from .project_paths import inside
from .project_service import ProjectService
from .rpc import INVALID_PARAMS, RpcError, app_error
from .shapes import SHAPE_TASKS, ShapeService
from .training import MODEL_NOT_FOUND, TrainingService

AI_ASSIST_FEATURE = "forge.annotation.ai_assist"
MODEL_TASK_MISMATCH = "BT-ENG-2122"   # the chosen model was trained for another task
NOTHING_TO_LABEL = "BT-ENG-2123"      # no pictures match the chosen scope
AUTO_LABEL_RUNNING = "BT-ENG-2124"
MAX_IMAGES = 20000


def _export_task(task: str | None) -> str:
    return "shapes" if task in SHAPE_TASKS else "classification"


class AutoLabelService:
    def __init__(self, projects: ProjectService, jobs: Jobs, dataset: DatasetService, shapes: ShapeService,
                 training: TrainingService) -> None:
        self.projects = projects
        self.jobs = jobs
        self.dataset = dataset
        self.shapes = shapes
        self.training = training

    # ---------------------------------------------------------------- start

    def start(self, params: dict[str, Any]) -> dict[str, Any]:
        current, _st = self.projects.require_writable(AI_ASSIST_FEATURE)
        if self.jobs.running("autolabel"):
            raise app_error(AUTO_LABEL_RUNNING, "auto label is already running")
        threshold = params.get("threshold", 0.5)
        if not isinstance(threshold, (int, float)) or isinstance(threshold, bool) or not 0.05 <= threshold <= 0.99:
            raise RpcError(INVALID_PARAMS, "threshold must be 0.05-0.99")
        scope = params.get("scope", "unlabeled")
        if scope not in ("unlabeled", "selected"):
            raise RpcError(INVALID_PARAMS, "scope must be unlabeled or selected")
        artifact = Path(self.training.export_path({"name": params.get("name")})["path"])
        try:
            info = json.loads((artifact / "native.json").read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise app_error(MODEL_NOT_FOUND, "the model cannot be read") from exc
        task = current.summary["task"]
        if _export_task(info.get("task")) != _export_task(task) or (
                task == "detection" and info.get("task") != "detection"):
            raise app_error(MODEL_TASK_MISMATCH, "this model was trained for another kind of project",
                            model_task=info.get("task"))
        conn = current.conn
        shape_task = task in SHAPE_TASKS
        if scope == "selected":
            ids = params.get("image_ids")
            if not isinstance(ids, list) or not ids or len(ids) > MAX_IMAGES or not all(
                    isinstance(i, int) and not isinstance(i, bool) for i in ids):
                raise RpcError(INVALID_PARAMS, f"image_ids must be 1-{MAX_IMAGES} integers")
            ph = ",".join("?" * len(ids))
            rows = conn.execute(f"SELECT id, path FROM image WHERE status = 'ok' AND id IN ({ph}) ORDER BY id",  # noqa: S608
                                ids).fetchall()
        else:
            cond = "kind != 'label'" if shape_task else "kind = 'label'"
            rows = conn.execute(
                f"SELECT id, path FROM image i WHERE status = 'ok' AND NOT EXISTS (SELECT 1 FROM annotation a "  # noqa: S608
                f"WHERE a.image_id = i.id AND a.{cond}) ORDER BY id LIMIT ?", (MAX_IMAGES,)).fetchall()
        if not rows:
            raise app_error(NOTHING_TO_LABEL, "there are no pictures to label")
        folder = current.path
        items = [{"id": r[0], "path": str(p)} for r in rows if (p := inside(folder, r[1]))]
        replace_suggestions = scope == "selected"
        job = self.jobs.start("autolabel", str(folder),
                              lambda j: self._run(j, folder, artifact, items, float(threshold), task,
                                                  replace_suggestions))
        return {"job_id": job.id, "images": len(items)}

    # ---------------------------------------------------------------- job

    def _run(self, job: Job, folder: Path, artifact: Path, items: list[dict[str, Any]], threshold: float,
             task: str, replace_suggestions: bool) -> dict[str, Any] | None:
        job.detail = {"phase": "predicting", "done": 0, "total": len(items)}
        results = self.training.label_images(job, folder / "cache", artifact, items, threshold)
        if results is None:
            return None  # cancelled: the job manager reports it; nothing was saved
        job.detail = {"phase": "saving", "done": len(items), "total": len(items)}
        return self._save(folder, results, task, replace_suggestions)

    def _save(self, folder: Path, results: list[dict[str, Any]], task: str,
              replace_suggestions: bool) -> dict[str, Any]:
        conn = sqlite3.connect(folder / "project.db")
        conn.execute("PRAGMA busy_timeout = 5000")
        try:
            by_name = {n: i for i, n in conn.execute("SELECT id, name FROM class WHERE deleted = 0")}
            classes = set(by_name.values())
            labelled = suggestions = unreadable = 0
            unknown: set[str] = set()
            with conn:
                for r in results:
                    if not isinstance(r, dict) or not isinstance(r.get("id"), int):
                        continue
                    if "error" in r:
                        unreadable += 1
                        continue
                    if task in SHAPE_TASKS:
                        n = self._save_shapes(folder, conn, r, task, by_name, classes, unknown, replace_suggestions)
                    else:
                        n = self._save_label(conn, r, by_name, unknown, replace_suggestions)
                    if n:
                        labelled += 1
                        suggestions += n
            return {"images": len(results), "labelled": labelled, "suggestions": suggestions,
                    "unreadable": unreadable, "unknown_classes": sorted(unknown)[:20]}
        finally:
            conn.close()

    @staticmethod
    def _save_label(conn: sqlite3.Connection, r: dict[str, Any], by_name: dict[str, int], unknown: set[str],
                    replace_suggestions: bool) -> int:
        lab = r.get("label")
        if not isinstance(lab, dict):
            return 0
        cid = by_name.get(str(lab.get("class")))
        if cid is None:
            unknown.add(str(lab.get("class"))[:60])
            return 0
        existing = conn.execute("SELECT origin, review FROM annotation WHERE image_id = ? AND kind = 'label'",
                                (r["id"],)).fetchone()
        if existing and not (replace_suggestions and existing[0] == "model" and existing[1] == "none"):
            return 0  # never replace a person's label or a reviewed one
        conn.execute("DELETE FROM annotation WHERE image_id = ? AND kind = 'label'", (r["id"],))
        score = lab.get("score")
        conf = float(score) if isinstance(score, (int, float)) and 0 <= score <= 1 else None
        conn.execute("INSERT INTO annotation (image_id, class_id, kind, origin, confidence, review, updated_at) "
                     "VALUES (?, ?, 'label', 'model', ?, 'none', datetime('now'))", (r["id"], cid, conf))
        return 1

    def _save_shapes(self, folder: Path, conn: sqlite3.Connection, r: dict[str, Any], task: str,
                     by_name: dict[str, int], classes: set[int], unknown: set[str], replace_suggestions: bool) -> int:
        row = conn.execute("SELECT width, height FROM image WHERE id = ? AND status = 'ok'", (r["id"],)).fetchone()
        if not row:
            return 0
        w, h = row
        current = self.shapes._as_input(self.shapes._shapes(folder, conn, r["id"]))
        if not replace_suggestions and current:
            return 0  # "unlabeled" scope: someone annotated this picture meanwhile
        keep = [s for s in current if not (s["origin"] == "model" and s["review"] == "none")]
        new: list[dict[str, Any]] = []
        for o in r.get("objects", []) if isinstance(r.get("objects"), list) else []:
            cid = by_name.get(str(o.get("class")))
            if cid is None:
                unknown.add(str(o.get("class"))[:60])
                continue
            score = o.get("score")
            s: dict[str, Any] = {"class_id": cid, "origin": "model", "review": "none",
                                 "confidence": float(score) if isinstance(score, (int, float)) and 0 <= score <= 1
                                 else None}
            if task == "instance-segmentation" and isinstance(o.get("mask"), dict):
                s.update(kind="mask", mask=o["mask"])
            else:
                s.update(kind="box", box=o.get("box"))
            new.append(s)
        cleaned: list[dict[str, Any]] = []
        for s in keep + new:  # one bad suggestion (e.g. a tiny box) is dropped, not the whole picture
            with contextlib.suppress(RpcError):
                cleaned.extend(self.shapes._clean([s], w, h, classes))
        added = len(cleaned) - len(keep)
        if added <= 0 and len(keep) == len(current):
            return 0
        self.shapes._write(folder, conn, r["id"], cleaned)
        return max(added, 0)

    # ---------------------------------------------------------------- clear

    def clear(self, _params: dict[str, Any]) -> dict[str, Any]:
        """Removes every suggestion that was not reviewed yet (manual and reviewed annotations stay)."""
        current, _st = self.projects.require_writable()
        conn = current.conn
        masks = [m for (m,) in conn.execute(
            "SELECT mask_path FROM annotation WHERE origin = 'model' AND review = 'none' AND mask_path IS NOT NULL")]
        with conn:
            n = conn.execute("DELETE FROM annotation WHERE origin = 'model' AND review = 'none'").rowcount
        for m in masks:
            target = inside(current.path, m)
            if target and not conn.execute("SELECT 1 FROM annotation WHERE mask_path = ?", (m,)).fetchone():
                target.unlink(missing_ok=True)
        self.dataset._clear_history()
        return {"removed": n}

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        return {"annotation.autoLabel": self.start, "annotation.clearSuggestions": self.clear}
