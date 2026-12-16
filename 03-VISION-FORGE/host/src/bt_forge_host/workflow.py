"""BT-04.07 Workflow Designer: graphs of Input -> AI model nodes -> Output, validated, saved, versioned and run.

A workflow is a small DAG:

* ``input``  - the pictures to process (this project's dataset, or a folder picked in the main process);
* ``model``  - an exported model of this project (classification, detection or segmentation) with a confidence
  threshold, an optional class filter and, for detection / segmentation, "crop" (each found object becomes a
  picture for the next model);
* ``output`` - results as JSON / CSV in the project (``workflows/runs/<stamp>/``).

The licence decides how many AI nodes a workflow may have (``forge.workflow.max_ai_nodes``; Input / Output are not
counted). That check is the Client SDK's (``check_workflow`` / ``count_ai_nodes``), called through the licence
service, never re-implemented here and never based on the edition name. Pictures stay on this computer.
"""

from __future__ import annotations

import contextlib
import csv
import json
import shutil
import time
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from PIL import Image

from .jobs import Job, JobFailed, Jobs
from .project_paths import inside
from .project_service import ProjectService
from .rpc import INVALID_PARAMS, RpcError, app_error
from .shapes import SHAPE_TASKS
from .training import TrainingService

WORKFLOW_FEATURE = "forge.workflow.enabled"
DEBUG_FEATURE = "forge.workflow.debug"
VERSIONING_FEATURE = "forge.workflow.versioning"
WORKFLOW_INVALID = "BT-ENG-2301"     # the graph has problems (listed in data.problems)
WORKFLOW_NOT_FOUND = "BT-ENG-2302"
WORKFLOW_RUNNING = "BT-ENG-2303"
NOTHING_TO_RUN = "BT-ENG-2304"
MAX_NODES = 100
MAX_EDGES = 300
MAX_RUN_IMAGES = 5000
MAX_CROPS_PER_IMAGE = 50
NAME_MAX = 80
KINDS = ("input", "model", "output")
IMAGE_SUFFIXES = (".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff", ".webp")


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def _num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and v == v


# ---------------------------------------------------------------------------------------------- graph checks


def clean_graph(raw: Any) -> dict[str, Any]:
    """Structural cleaning of a graph sent by the page (unknown keys dropped, sizes bounded)."""
    if not isinstance(raw, dict):
        raise RpcError(INVALID_PARAMS, "graph must be an object")
    nodes, edges = raw.get("nodes"), raw.get("edges")
    if not isinstance(nodes, list) or not isinstance(edges, list) or len(nodes) > MAX_NODES or len(edges) > MAX_EDGES:
        raise RpcError(INVALID_PARAMS, f"graph needs nodes (at most {MAX_NODES}) and edges (at most {MAX_EDGES})")
    out_nodes, seen = [], set()
    for n in nodes:
        if not isinstance(n, dict) or not isinstance(n.get("id"), str) or not 0 < len(n["id"]) <= 40 \
                or n.get("kind") not in KINDS or n["id"] in seen:
            raise RpcError(INVALID_PARAMS, "each node needs a unique id and a kind (input, model, output)")
        seen.add(n["id"])
        cfg = n.get("config") if isinstance(n.get("config"), dict) else {}
        node: dict[str, Any] = {"id": n["id"], "kind": n["kind"],
                                "x": float(n["x"]) if _num(n.get("x")) else 0.0,
                                "y": float(n["y"]) if _num(n.get("y")) else 0.0}
        if n["kind"] == "input":
            node["config"] = {"source": cfg.get("source") if cfg.get("source") in ("project", "folder") else "project"}
        elif n["kind"] == "model":
            th = cfg.get("threshold", 0.5)
            classes = cfg.get("classes", [])
            node["config"] = {
                "export": cfg.get("export") if isinstance(cfg.get("export"), str) else "",
                "threshold": float(th) if _num(th) and 0.05 <= th <= 0.99 else 0.5,
                "classes": [str(c)[:60] for c in classes][:100] if isinstance(classes, list) else [],
                "crop": cfg.get("crop") is True,
                "label": str(cfg.get("label", ""))[:40],
            }
        else:
            node["config"] = {"format": cfg.get("format") if cfg.get("format") in ("csv", "json") else "csv"}
        out_nodes.append(node)
    out_edges = []
    for e in edges:
        if not isinstance(e, dict) or not isinstance(e.get("from"), str) or not isinstance(e.get("to"), str):
            raise RpcError(INVALID_PARAMS, "each edge needs from and to")
        out_edges.append({"from": e["from"], "to": e["to"]})
    return {"nodes": out_nodes, "edges": out_edges}


def problems(graph: dict[str, Any], exports: dict[str, str]) -> list[dict[str, Any]]:
    """Everything that stops a workflow from running, as {code, node?} (the page explains each code).

    ``exports`` maps the export names of this project to their task.
    """
    out: list[dict[str, Any]] = []
    nodes = {n["id"]: n for n in graph["nodes"]}
    inputs = [n for n in graph["nodes"] if n["kind"] == "input"]
    outputs = [n for n in graph["nodes"] if n["kind"] == "output"]
    models = [n for n in graph["nodes"] if n["kind"] == "model"]
    if not inputs:
        out.append({"code": "no_input"})
    if len(inputs) > 1:
        out += [{"code": "many_inputs", "node": n["id"]} for n in inputs[1:]]
    if not outputs:
        out.append({"code": "no_output"})
    if not models:
        out.append({"code": "no_model"})
    incoming: dict[str, list[str]] = {i: [] for i in nodes}
    outgoing: dict[str, list[str]] = {i: [] for i in nodes}
    pairs = set()
    for e in graph["edges"]:
        a, b = e["from"], e["to"]
        if a not in nodes or b not in nodes or a == b or (a, b) in pairs:
            out.append({"code": "bad_edge", "node": a if a in nodes else None})
            continue
        if nodes[a]["kind"] == "output":
            out.append({"code": "out_of_output", "node": a})
            continue
        if nodes[b]["kind"] == "input":
            out.append({"code": "into_input", "node": b})
            continue
        pairs.add((a, b))
        incoming[b].append(a)
        outgoing[a].append(b)
    for n in graph["nodes"]:
        if n["kind"] != "input" and len(incoming[n["id"]]) != 1:
            out.append({"code": "needs_one_input" if not incoming[n["id"]] else "too_many_inputs", "node": n["id"]})
        if n["kind"] != "output" and not outgoing[n["id"]]:
            out.append({"code": "dead_end", "node": n["id"]})
    if _has_cycle(nodes, outgoing):
        out.append({"code": "cycle"})
    for n in models:
        cfg = n["config"]
        task = exports.get(cfg["export"])
        if not cfg["export"] or task is None:
            out.append({"code": "model_missing", "node": n["id"]})
            continue
        if cfg["crop"] and task not in SHAPE_TASKS:
            out.append({"code": "crop_needs_objects", "node": n["id"]})
    return out


def _has_cycle(nodes: dict[str, Any], outgoing: dict[str, list[str]]) -> bool:
    state: dict[str, int] = {}

    def visit(i: str) -> bool:
        if state.get(i) == 1:
            return True
        if state.get(i) == 2:
            return False
        state[i] = 1
        if any(visit(j) for j in outgoing[i]):
            return True
        state[i] = 2
        return False

    return any(visit(i) for i in nodes)


def order(graph: dict[str, Any]) -> list[dict[str, Any]]:
    """Nodes in run order (inputs first); assumes ``problems`` found nothing."""
    nodes = {n["id"]: n for n in graph["nodes"]}
    deg = {i: 0 for i in nodes}
    outgoing: dict[str, list[str]] = {i: [] for i in nodes}
    for e in graph["edges"]:
        deg[e["to"]] += 1
        outgoing[e["from"]].append(e["to"])
    ready = [i for i, d in deg.items() if d == 0]
    seq = []
    while ready:
        i = ready.pop(0)
        seq.append(nodes[i])
        for j in outgoing[i]:
            deg[j] -= 1
            if deg[j] == 0:
                ready.append(j)
    return seq


# ---------------------------------------------------------------------------------------------- execution

Predict = Callable[[dict[str, Any], list[dict[str, Any]]], list[dict[str, Any]] | None]


def execute(graph: dict[str, Any], roots: list[dict[str, Any]], predict: Predict, crop_dir: Path,
            cancelled: Callable[[], bool] = lambda: False,
            progress: Callable[[float], None] = lambda _p: None) -> dict[str, Any] | None:
    """Runs the graph on root pictures ``[{"id", "path", "name", "image_id"?}]``.

    ``predict(model_node, items)`` returns one engine result per item (``{"id", "label"|"objects"|"error"}``),
    or None when cancelled. Returns records per output node and a per-node trace (counts, time, samples).
    """
    seq = order(graph)
    incoming = {e["to"]: e["from"] for e in graph["edges"]}
    produced: dict[str, list[dict[str, Any]]] = {}
    trace: list[dict[str, Any]] = []
    outputs: dict[str, list[dict[str, Any]]] = {}
    model_nodes = [n for n in seq if n["kind"] == "model"]
    done_models = 0
    crop_dir.mkdir(parents=True, exist_ok=True)
    next_id = [0]

    def new_id() -> int:
        next_id[0] += 1
        return next_id[0]

    for node in seq:
        if cancelled():
            return None
        start = time.perf_counter()
        if node["kind"] == "input":
            for r in roots:
                _image_size(r)
            items = [{"id": new_id(), "path": r["path"], "root": r, "offset": [0.0, 0.0], "results": []}
                     for r in roots]
            produced[node["id"]] = items
            trace.append({"node": node["id"], "kind": "input", "in": len(roots), "out": len(items), "ms": 0.0})
            continue
        items_in = produced.get(incoming.get(node["id"], ""), [])
        if node["kind"] == "output":
            outputs[node["id"]] = items_in
            produced[node["id"]] = items_in
            trace.append({"node": node["id"], "kind": "output", "in": len(items_in), "out": len(items_in),
                          "ms": round((time.perf_counter() - start) * 1000, 1)})
            continue
        cfg = node["config"]
        results = predict(node, items_in) if items_in else []
        if results is None:
            return None
        by_id = {r.get("id"): r for r in results if isinstance(r, dict)}
        keep_classes = set(cfg["classes"])
        out_items: list[dict[str, Any]] = []
        errors = 0
        for it in items_in:
            r = by_id.get(it["id"], {})
            if "error" in r:
                errors += 1
                continue
            if "label" in r:
                lab = r["label"]
                if lab.get("score", 0) < cfg["threshold"] or (keep_classes and lab.get("class") not in keep_classes):
                    continue
                rec = {"node": node["id"], "class": lab.get("class"), "score": lab.get("score")}
                out_items.append({**it, "results": [*it["results"], rec]})
                continue
            objs = [o for o in r.get("objects", []) if o.get("score", 0) >= cfg["threshold"]
                    and (not keep_classes or o.get("class") in keep_classes)]
            ox, oy = it["offset"]
            if cfg["crop"]:
                for k, o in enumerate(objs[:MAX_CROPS_PER_IMAGE]):
                    x, y, w, h = (float(v) for v in o["box"])
                    box_root = [round(x + ox, 1), round(y + oy, 1), round(w, 1), round(h, 1)]
                    rec = {"node": node["id"], "class": o.get("class"), "score": o.get("score"), "box": box_root,
                           **_area(o)}
                    crop = crop_dir / f"{it['id']}-{k}.png"
                    try:
                        with Image.open(it["path"]) as im:
                            im.convert("RGB").crop((int(x), int(y), int(x + w) or 1, int(y + h) or 1)).save(crop)
                    except OSError:
                        errors += 1
                        continue
                    out_items.append({"id": new_id(), "path": str(crop), "root": it["root"],
                                      "offset": [ox + x, oy + y], "results": [*it["results"], rec]})
            elif objs:
                recs = [{"node": node["id"], "class": o.get("class"), "score": o.get("score"),
                         "box": [round(float(o["box"][0]) + ox, 1), round(float(o["box"][1]) + oy, 1),
                                 round(float(o["box"][2]), 1), round(float(o["box"][3]), 1)], **_area(o)}
                        for o in objs]
                out_items.append({**it, "results": [*it["results"], *recs]})
        produced[node["id"]] = out_items
        done_models += 1
        progress(done_models / max(1, len(model_nodes)))
        trace.append({"node": node["id"], "kind": "model", "in": len(items_in), "out": len(out_items),
                      "errors": errors, "ms": round((time.perf_counter() - start) * 1000, 1),
                      "samples": [_public(i) for i in out_items[:5]]})
    return {"outputs": {k: [_public(i) for i in v] for k, v in outputs.items()}, "trace": trace}


def _public(item: dict[str, Any]) -> dict[str, Any]:
    root = item["root"]
    out: dict[str, Any] = {"image": root.get("name"), "results": item["results"]}
    if root.get("image_id") is not None:
        out["image_id"] = root["image_id"]
    if root.get("width"):
        out["size"] = [root["width"], root["height"]]
    return out


# ------------------------------------------------------------------------- BT-04.06.18 quantitative analysis


def _image_size(root: dict[str, Any]) -> None:
    """Width / height of a root picture (header only), for area percentages."""
    if "width" in root:
        return
    try:
        with Image.open(root["path"]) as im:
            root["width"], root["height"] = int(im.width), int(im.height)
    except OSError:
        root["width"] = root["height"] = 0


def _area(obj: dict[str, Any]) -> dict[str, Any]:
    """Object area in pixels: the mask's when the model gives one (segmentation), else the box's."""
    mask = obj.get("mask")
    if isinstance(mask, dict) and isinstance(mask.get("counts"), list):
        return {"area": int(sum(int(c) for c in mask["counts"][1::2])), "area_from": "mask"}
    try:
        w, h = float(obj["box"][2]), float(obj["box"][3])
    except (KeyError, IndexError, TypeError, ValueError):
        return {}
    return {"area": round(max(0.0, w) * max(0.0, h), 1), "area_from": "box"}


def measure_image(rec: dict[str, Any]) -> dict[str, Any]:
    """Numbers for one picture: objects (or the picture's label) per class, total area and its share."""
    results = rec["results"]
    last = results[-1].get("node") if results else None
    final = [r for r in results if r.get("node") == last]
    counts: dict[str, int] = {}
    area = 0.0
    scores = []
    for r in final:
        cls = str(r.get("class"))
        counts[cls] = counts.get(cls, 0) + 1
        if isinstance(r.get("area"), int | float):
            area += float(r["area"])
        if isinstance(r.get("score"), int | float):
            scores.append(float(r["score"]))
    size = rec.get("size") or [0, 0]
    pixels = float(size[0]) * float(size[1])
    objects = sum(1 for r in final if "box" in r)
    return {
        "image": rec["image"],
        "objects": objects,
        "counts": counts,
        "area_px": round(area, 1) if objects else None,
        "area_percent": round(100.0 * area / pixels, 3) if objects and pixels else None,
        "mean_score": round(sum(scores) / len(scores), 4) if scores else None,
    }


def group_by_image(records: list[dict[str, Any]], roots: list[dict[str, Any]] | None = None) -> list[dict[str, Any]]:
    """One record per root picture: crops of the same picture are merged, and pictures where nothing passed
    (no record reached the output) are kept with no results, so they count as 0."""
    merged: dict[str, dict[str, Any]] = {}
    for root in roots or []:
        key = f"{root.get('image_id')}|{root.get('name')}"
        merged.setdefault(key, {"image": root.get("name"), "results": [],
                                "size": [root.get("width", 0), root.get("height", 0)]})
    for rec in records:
        key = f"{rec.get('image_id')}|{rec.get('image')}"
        m = merged.setdefault(key, {"image": rec["image"], "results": [], "size": rec.get("size")})
        if rec.get("size"):
            m["size"] = rec["size"]
        seen = {id(r) for r in m["results"]}
        m["results"].extend(r for r in rec["results"] if id(r) not in seen)
    return list(merged.values())


def measure(records: list[dict[str, Any]], roots: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Per-picture numbers plus per-class totals (count, pictures, area min / mean / max, mean confidence)."""
    records = group_by_image(records, roots)
    rows = [measure_image(r) for r in records]
    by_class: dict[str, dict[str, Any]] = {}
    for rec in records:
        results = rec["results"]
        if not results:
            continue
        last = results[-1].get("node")
        seen: set[str] = set()
        for r in results:
            if r.get("node") != last:
                continue
            cls = str(r.get("class"))
            c = by_class.setdefault(cls, {"class": cls, "count": 0, "images": 0, "areas": [], "scores": []})
            c["count"] += 1
            if cls not in seen:
                c["images"] += 1
                seen.add(cls)
            if isinstance(r.get("area"), int | float):
                c["areas"].append(float(r["area"]))
            if isinstance(r.get("score"), int | float):
                c["scores"].append(float(r["score"]))
    classes = []
    for c in by_class.values():
        areas, scores = c.pop("areas"), c.pop("scores")
        c["area_min"] = round(min(areas), 1) if areas else None
        c["area_mean"] = round(sum(areas) / len(areas), 1) if areas else None
        c["area_max"] = round(max(areas), 1) if areas else None
        c["mean_score"] = round(sum(scores) / len(scores), 4) if scores else None
        classes.append(c)
    classes.sort(key=lambda c: (-c["count"], c["class"]))
    with_any = sum(1 for r in rows if r["counts"])
    return {"images": len(rows), "images_with_results": with_any, "classes": classes, "rows": rows}


def _write_measure(path: Path, m: dict[str, Any]) -> None:
    classes = [c["class"] for c in m["classes"]]
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["image", "objects", *[f"count:{_safe_cell(c)}" for c in classes], "area_px", "area_percent",
                    "mean_score"])
        for r in m["rows"]:
            w.writerow([_safe_cell(r["image"]), r["objects"], *[r["counts"].get(c, 0) for c in classes],
                        "" if r["area_px"] is None else r["area_px"],
                        "" if r["area_percent"] is None else r["area_percent"],
                        "" if r["mean_score"] is None else r["mean_score"]])


# ---------------------------------------------------------------------------------------------- service


class WorkflowService:
    def __init__(self, projects: ProjectService, jobs: Jobs, training: TrainingService,
                 check_licence: Callable[[dict[str, Any]], dict[str, Any]]) -> None:
        self.projects = projects
        self.jobs = jobs
        self.training = training
        self.check_licence = check_licence  # license.checkWorkflow (SDK check_workflow / count_ai_nodes)

    # ------------------------------------------------------------------ helpers

    def _exports(self, folder: Path) -> dict[str, str]:
        out = {}
        exp = folder / "exports"
        if exp.is_dir():
            for d in exp.iterdir():
                desc = d / "native.json"
                if desc.is_file() and desc.stat().st_size < 1024 * 1024:
                    with contextlib.suppress(OSError, ValueError):
                        out[d.name] = str(json.loads(desc.read_text(encoding="utf-8")).get("task"))
        return out

    def _licence(self, graph: dict[str, Any]) -> dict[str, Any]:
        """SDK check of the AI node count; raises BT-ENG-1003 (WorkflowLimitError) with used / allowed."""
        return self.check_licence({"nodes": [{"kind": n["kind"]} for n in graph["nodes"]]})

    def _has(self, feature: str) -> bool:
        st = self.projects._license_status()
        return bool(st and st.has(feature))

    # ------------------------------------------------------------------ check / save / load

    def validate(self, params: dict[str, Any]) -> dict[str, Any]:
        current = self.projects.require_open()
        graph = clean_graph(params.get("graph"))
        found = problems(graph, self._exports(current.path))
        try:
            lic = self._licence(graph)
            limit = {"used": lic.get("used"), "allowed": lic.get("allowed"), "ok": True}
        except RpcError as exc:
            data = exc.data or {}
            limit = {"used": data.get("used"), "allowed": data.get("allowed"), "ok": False,
                     "code": data.get("code", exc.code)}
        return {"problems": found, "ai_nodes": limit, "valid": not found and limit["ok"]}

    def save(self, params: dict[str, Any]) -> dict[str, Any]:
        current, _st = self.projects.require_writable(WORKFLOW_FEATURE)
        name = params.get("name")
        if not isinstance(name, str) or not name.strip() or len(name) > NAME_MAX:
            raise RpcError(INVALID_PARAMS, f"name must be 1-{NAME_MAX} characters")
        name = name.strip()
        graph = clean_graph(params.get("graph"))
        self._licence(graph)  # a workflow over the licence limit is not saved
        new_version = params.get("new_version") is True
        conn = current.conn
        latest = conn.execute("SELECT id, version FROM workflow WHERE name = ? ORDER BY version DESC LIMIT 1",
                              (name,)).fetchone()
        now = _now()
        with conn:
            if latest and not (new_version and self._has(VERSIONING_FEATURE)):
                conn.execute("UPDATE workflow SET graph = ?, updated_at = ? WHERE id = ?",
                             (json.dumps(graph), now, latest[0]))
                wid, version = latest
            else:
                version = (latest[1] + 1) if latest else 1
                wid = conn.execute("INSERT INTO workflow (name, version, graph, updated_at) VALUES (?, ?, ?, ?)",
                                   (name, version, json.dumps(graph), now)).lastrowid
        return {"id": wid, "name": name, "version": version, "updated_at": now}

    def list(self, _params: dict[str, Any]) -> dict[str, Any]:
        conn = self.projects.require_open().conn
        rows = conn.execute(
            "SELECT w.id, w.name, w.version, w.updated_at, w.graph, (SELECT COUNT(*) FROM workflow v WHERE "
            "v.name = w.name) FROM workflow w WHERE w.version = (SELECT MAX(version) FROM workflow x "
            "WHERE x.name = w.name) ORDER BY w.updated_at DESC LIMIT 200").fetchall()
        out = []
        for wid, name, version, updated, graph, versions in rows:
            nodes = json.loads(graph).get("nodes", [])
            out.append({"id": wid, "name": name, "version": version, "versions": versions, "updated_at": updated,
                        "nodes": len(nodes), "ai_nodes": sum(1 for n in nodes if n.get("kind") == "model")})
        return {"workflows": out}

    def get(self, params: dict[str, Any]) -> dict[str, Any]:
        conn = self.projects.require_open().conn
        wid = params.get("id")
        if not isinstance(wid, int) or isinstance(wid, bool):
            raise RpcError(INVALID_PARAMS, "id must be an integer")
        row = conn.execute("SELECT id, name, version, graph, updated_at FROM workflow WHERE id = ?", (wid,)).fetchone()
        if not row:
            raise app_error(WORKFLOW_NOT_FOUND, "no such workflow")
        return {"id": row[0], "name": row[1], "version": row[2], "graph": json.loads(row[3]), "updated_at": row[4]}

    def versions(self, params: dict[str, Any]) -> dict[str, Any]:
        conn = self.projects.require_open().conn
        name = params.get("name")
        if not isinstance(name, str) or len(name) > NAME_MAX:
            raise RpcError(INVALID_PARAMS, "name is invalid")
        rows = conn.execute("SELECT id, version, updated_at FROM workflow WHERE name = ? ORDER BY version DESC",
                            (name,)).fetchall()
        return {"versions": [{"id": r[0], "version": r[1], "updated_at": r[2]} for r in rows]}

    def delete(self, params: dict[str, Any]) -> dict[str, Any]:
        current, _st = self.projects.require_writable()
        name = params.get("name")
        if not isinstance(name, str) or len(name) > NAME_MAX:
            raise RpcError(INVALID_PARAMS, "name is invalid")
        with current.conn:
            n = current.conn.execute("DELETE FROM workflow WHERE name = ?", (name,)).rowcount
        return {"removed": n}

    # ------------------------------------------------------------------ run / preview

    def _prepare(self, raw_graph: Any) -> tuple[Any, dict[str, Any], dict[str, str]]:
        current, _st = self.projects.require_writable(WORKFLOW_FEATURE)
        graph = clean_graph(raw_graph)
        exports = self._exports(current.path)
        found = problems(graph, exports)
        if found:
            raise app_error(WORKFLOW_INVALID, "the workflow has problems", problems=found[:50])
        self._licence(graph)
        if self.jobs.running("workflow"):
            raise app_error(WORKFLOW_RUNNING, "a workflow is already running")
        return current, graph, exports

    def _predictor(self, job: Job, folder: Path, work: Path) -> Predict:
        def predict(node: dict[str, Any], items: list[dict[str, Any]]) -> list[dict[str, Any]] | None:
            artifact = folder / "exports" / node["config"]["export"]
            return self.training.label_images(job, work, artifact,
                                              [{"id": i["id"], "path": i["path"]} for i in items],
                                              node["config"]["threshold"], share=1.0)
        return predict

    def run(self, params: dict[str, Any]) -> dict[str, Any]:
        """Runs on the project's pictures, or on ``folder`` (given by the main process after a folder dialog)."""
        current, graph, _exports = self._prepare(params.get("graph"))
        folder = current.path
        debug = params.get("debug") is True and self._has(DEBUG_FEATURE)
        roots = self._roots(current, params)
        if not roots:
            raise app_error(NOTHING_TO_RUN, "there are no pictures to process")
        name = str(params.get("name") or "workflow")[:NAME_MAX]

        def work(job: Job) -> dict[str, Any] | None:
            stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
            out_dir = folder / "workflows" / "runs" / f"{stamp}-{job.id[:8]}"
            tmp = folder / "cache" / f"workflow-{job.id}"
            try:
                job.detail = {"phase": "running", "images": len(roots)}
                res = execute(graph, roots, self._predictor(job, folder, tmp), tmp / "crops",
                              cancelled=job.cancel.is_set,
                              progress=lambda p: setattr(job, "progress", min(0.98, p)))
                if res is None:
                    return None
                out_dir.mkdir(parents=True, exist_ok=True)
                files = []
                measures: dict[str, Any] = {}
                for node in graph["nodes"]:
                    if node["kind"] != "output":
                        continue
                    records = res["outputs"].get(node["id"], [])
                    fname = f"{node['id']}.{node['config']['format']}"
                    _write_output(out_dir / fname, node["config"]["format"], records)
                    files.append(fname)
                    m = measure(records, roots)
                    measures[node["id"]] = {k: v for k, v in m.items() if k != "rows"} | {"rows": m["rows"][:200]}
                    sname = f"{node['id']}-summary.csv"
                    _write_measure(out_dir / sname, m)
                    files.append(sname)
                (out_dir / "workflow.json").write_text(json.dumps({"name": name, "graph": graph, "run_at": _now(),
                                                                   "images": len(roots)}), encoding="utf-8")
                summary = {"images": len(roots), "folder": out_dir.relative_to(folder).as_posix(), "files": files,
                           "outputs": {k: len(v) for k, v in res["outputs"].items()},
                           "counts": _class_counts(res["outputs"]), "measures": measures}
                if debug:
                    summary["trace"] = res["trace"]
                else:
                    summary["trace"] = [{k: v for k, v in t.items() if k != "samples"} for t in res["trace"]]
                return summary
            finally:
                shutil.rmtree(tmp, ignore_errors=True)

        return {"job_id": self.jobs.start("workflow", str(folder), work).id, "images": len(roots)}

    def preview(self, params: dict[str, Any]) -> dict[str, Any]:
        """BT-04.07.07 / .08: one picture through the (unsaved) graph, with every node's result."""
        current, graph, _exports = self._prepare(params.get("graph"))
        folder = current.path
        image_id = params.get("image_id")
        path = params.get("image")
        if isinstance(image_id, int) and not isinstance(image_id, bool):
            row = current.conn.execute("SELECT id, path FROM image WHERE id = ? AND status = 'ok'",
                                       (image_id,)).fetchone()
            if not row:
                raise app_error(NOTHING_TO_RUN, "the picture does not exist")
            roots = [{"id": row[0], "path": str(folder / row[1]), "name": Path(row[1]).name, "image_id": row[0]}]
        elif isinstance(path, str) and Path(path).is_absolute() and Path(path).is_file() \
                and Path(path).suffix.lower() in IMAGE_SUFFIXES:
            roots = [{"id": 0, "path": path, "name": Path(path).name}]
        else:
            raise RpcError(INVALID_PARAMS, "image_id or an image file is required")
        debug = self._has(DEBUG_FEATURE)

        def work(job: Job) -> dict[str, Any] | None:
            tmp = folder / "cache" / f"workflow-{job.id}"
            try:
                res = execute(graph, roots, self._predictor(job, folder, tmp), tmp / "crops",
                              cancelled=job.cancel.is_set)
                if res is None:
                    return None
                out = {"image": roots[0]["name"], "image_id": roots[0].get("image_id"), "outputs": res["outputs"],
                       "debug": debug,
                       "measures": {k: measure(v, roots) for k, v in res["outputs"].items()}}
                out["trace"] = res["trace"] if debug else \
                    [{k: v for k, v in t.items() if k not in ("samples",)} for t in res["trace"]]
                return out
            finally:
                shutil.rmtree(tmp, ignore_errors=True)

        return {"job_id": self.jobs.start("workflow_preview", str(folder), work).id}

    def _roots(self, current: Any, params: dict[str, Any]) -> list[dict[str, Any]]:
        src = params.get("folder")
        limit = params.get("limit", MAX_RUN_IMAGES)
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= MAX_RUN_IMAGES:
            raise RpcError(INVALID_PARAMS, f"limit must be 1-{MAX_RUN_IMAGES}")
        if src is not None:
            if not isinstance(src, str) or not Path(src).is_absolute() or not Path(src).is_dir():
                raise RpcError(INVALID_PARAMS, "folder must be an existing folder")
            files = sorted(p for p in Path(src).iterdir() if p.is_file() and p.suffix.lower() in IMAGE_SUFFIXES)
            return [{"id": n, "path": str(p), "name": p.name} for n, p in enumerate(files[:limit])]
        rows = current.conn.execute("SELECT id, path FROM image WHERE status = 'ok' ORDER BY id LIMIT ?",
                                    (limit,)).fetchall()
        return [{"id": r[0], "path": str(p), "name": Path(r[1]).name, "image_id": r[0]}
                for r in rows if (p := inside(current.path, r[1]))]

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        return {"workflow.validate": self.validate, "workflow.save": self.save, "workflow.list": self.list,
                "workflow.get": self.get, "workflow.versions": self.versions, "workflow.delete": self.delete,
                "workflow.run": self.run, "workflow.preview": self.preview}


def _class_counts(outputs: dict[str, list[dict[str, Any]]]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for records in outputs.values():
        for rec in records:
            if rec["results"]:
                last = rec["results"][-1]
                counts[str(last.get("class"))] = counts.get(str(last.get("class")), 0) + 1
    return counts


def _write_output(path: Path, fmt: str, records: list[dict[str, Any]]) -> None:
    if fmt == "json":
        path.write_text(json.dumps(records, ensure_ascii=False, indent=1), encoding="utf-8")
        return
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["image", "step", "node", "class", "score", "x", "y", "width", "height"])
        for rec in records:
            for step, r in enumerate(rec["results"], start=1):
                box = r.get("box") or ["", "", "", ""]
                w.writerow([_safe_cell(rec["image"]), step, r.get("node"), _safe_cell(r.get("class")),
                            r.get("score"), *box])


def _safe_cell(v: Any) -> str:
    """CSV injection guard: a cell starting with = + - @ is prefixed with ' for spreadsheet programs."""
    s = "" if v is None else str(v)
    return f"'{s}" if s[:1] in ("=", "+", "-", "@", "\t", "\r") else s


__all__ = ["JobFailed", "WorkflowService", "clean_graph", "execute", "measure", "order", "problems"]
