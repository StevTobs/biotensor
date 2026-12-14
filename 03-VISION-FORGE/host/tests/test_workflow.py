"""BT-04.07 Workflow Designer: graph checks, licence AI-node limit (SDK), save / versions, run and preview."""
from __future__ import annotations

import csv
import json

import pytest
from bt_license_client import LicenseClient

from bt_forge_host.config import HostConfig
from bt_forge_host.license_service import WORKFLOW_LIMIT, LicenseService
from bt_forge_host.rpc import RpcError
from bt_forge_host.training import TrainingService
from bt_forge_host.workflow import (
    WORKFLOW_INVALID,
    WorkflowService,
    _safe_cell,
    clean_graph,
    execute,
    measure,
    order,
    problems,
)

from .test_dataset import make_images, run_import, setup, wait
from .test_project_service import err, status
from .test_project_settings import Licence
from .test_training import FULL, WEIGHTS
from .test_training_shapes import needs_engine, shape_project

LITE = {**FULL, "forge.workflow.enabled": True, "forge.workflow.max_ai_nodes": 2}
PRO = {**FULL, "forge.workflow.enabled": True, "forge.workflow.max_ai_nodes": -1, "forge.workflow.debug": True,
       "forge.workflow.versioning": True}


class FakeClient:
    """Only status(); the limit check itself is the real SDK method."""

    def __init__(self, lic: Licence) -> None:
        self.lic = lic

    def status(self):
        return self.lic()

    def check_workflow(self, nodes, st=None):
        return LicenseClient.check_workflow(self, nodes, st)  # type: ignore[arg-type]


def licence_check(lic: Licence):
    svc = LicenseService(HostConfig("test", "https://licence.invalid", {"k": "x"}), lambda: FakeClient(lic))
    return svc.check_workflow


def graph(models: int = 1, export: str = "m1", crop: bool = False) -> dict:
    nodes = [{"id": "in", "kind": "input", "x": 0, "y": 0, "config": {"source": "project"}}]
    edges = []
    prev = "in"
    for i in range(models):
        nid = f"m{i}"
        nodes.append({"id": nid, "kind": "model", "config": {"export": export, "threshold": 0.3,
                                                              "crop": crop and i == 0}})
        edges.append({"from": prev, "to": nid})
        prev = nid
    nodes.append({"id": "out", "kind": "output", "config": {"format": "csv"}})
    edges.append({"from": prev, "to": "out"})
    return {"nodes": nodes, "edges": edges}


def test_graph_problems_are_found():
    ok = clean_graph(graph())
    assert problems(ok, {"m1": "detection"}) == []
    assert [n["id"] for n in order(ok)] == ["in", "m0", "out"]

    codes = lambda g, ex=None: {p["code"] for p in problems(clean_graph(g), ex or {"m1": "detection"})}  # noqa: E731
    assert codes({"nodes": [], "edges": []}) >= {"no_input", "no_output", "no_model"}
    g = graph()
    g["edges"].append({"from": "out", "to": "m0"})
    assert "out_of_output" in codes(g)
    g = graph(2)
    g["edges"].append({"from": "m1", "to": "m0"})  # cycle and two inputs into m0
    assert {"cycle", "too_many_inputs"} <= codes(g)
    g = graph()
    g["edges"] = g["edges"][:1]  # m0 goes nowhere, out has no input
    assert {"dead_end", "needs_one_input"} <= codes(g)
    assert "model_missing" in codes(graph(export="nope"))
    assert "crop_needs_objects" in codes(graph(crop=True), {"m1": "classification"})
    g = graph()
    g["nodes"].append({"id": "in2", "kind": "input"})
    assert "many_inputs" in codes(g)
    with pytest.raises(RpcError):
        clean_graph({"nodes": [{"id": "a", "kind": "script"}], "edges": []})
    with pytest.raises(RpcError):
        clean_graph({"nodes": [{"id": "a", "kind": "input"}, {"id": "a", "kind": "output"}], "edges": []})


def test_execute_chains_models_with_crops(tmp_path):
    from PIL import Image

    pic = tmp_path / "a.png"
    Image.new("RGB", (100, 80), "white").save(pic)
    g = clean_graph(graph(2, crop=True))
    g["nodes"][2]["config"]["classes"] = ["ok"]  # second model keeps only "ok"

    def predict(node, items):
        if node["id"] == "m0":
            return [{"id": i["id"], "objects": [{"class": "part", "score": 0.9, "box": [10, 20, 30, 40]},
                                                {"class": "part", "score": 0.1, "box": [0, 0, 5, 5]}]} for i in items]
        return [{"id": i["id"], "label": {"class": "ok", "score": 0.8}} for i in items]

    res = execute(g, [{"id": 1, "path": str(pic), "name": "a.png"}], predict, tmp_path / "crops")
    recs = res["outputs"]["out"]
    assert len(recs) == 1  # the low-score object was filtered out by the threshold
    assert recs[0]["results"][0]["box"] == [10.0, 20.0, 30.0, 40.0]
    assert recs[0]["results"][1] == {"node": "m1", "class": "ok", "score": 0.8}
    assert [t["out"] for t in res["trace"]] == [1, 1, 1, 1]
    with Image.open(next((tmp_path / "crops").iterdir())) as crop:
        assert crop.size == (30, 40)
    assert execute(g, [{"id": 1, "path": str(pic), "name": "a"}], lambda n, i: None, tmp_path / "c2") is None


def test_quantitative_measures_per_picture_and_class():
    roots = [{"id": 1, "name": "a.png", "image_id": 1, "width": 100, "height": 50},
             {"id": 2, "name": "b.png", "image_id": 2, "width": 100, "height": 50}]
    rec = {"image": "a.png", "image_id": 1, "size": [100, 50], "results": [
        {"node": "m", "class": "กุ้ง", "score": 0.9, "box": [0, 0, 10, 10], "area": 100.0, "area_from": "box"},
        {"node": "m", "class": "กุ้ง", "score": 0.7, "box": [20, 0, 10, 20], "area": 150, "area_from": "mask"},
        {"node": "m", "class": "ตับ", "score": 0.8, "box": [40, 0, 5, 5], "area": 25.0, "area_from": "box"}]}
    m = measure([rec], roots)
    assert m["images"] == 2 and m["images_with_results"] == 1
    a, b = m["rows"]
    assert a["objects"] == 3 and a["counts"] == {"กุ้ง": 2, "ตับ": 1}
    assert a["area_px"] == 275.0 and a["area_percent"] == pytest.approx(5.5)
    assert a["mean_score"] == pytest.approx(0.8)
    assert b == {"image": "b.png", "objects": 0, "counts": {}, "area_px": None, "area_percent": None,
                 "mean_score": None}
    shrimp = m["classes"][0]
    assert shrimp == {"class": "กุ้ง", "count": 2, "images": 1, "area_min": 100.0, "area_mean": 125.0,
                      "area_max": 150.0, "mean_score": 0.8}
    # mask area = foreground runs of the RLE (first run is background)
    from bt_forge_host.workflow import _area
    assert _area({"box": [0, 0, 4, 4], "mask": {"size": [4, 4], "counts": [3, 5, 2, 6]}}) == \
        {"area": 11, "area_from": "mask"}
    assert _area({"box": [0, 0, 4, 2]}) == {"area": 8.0, "area_from": "box"}


def test_csv_cells_cannot_start_formulas():
    assert _safe_cell("=cmd()") == "'=cmd()"
    assert _safe_cell("ok") == "ok"
    assert _safe_cell(None) == ""


def _service(tmp_path, ents):
    lic = Licence(status(entitlements=ents))
    ds, projects, jobs, folder = setup(tmp_path, task="detection", licence=lic)
    tr = TrainingService(projects, jobs, None, None, WEIGHTS)
    return WorkflowService(projects, jobs, tr, licence_check(lic)), ds, projects, jobs, folder


def test_lite_allows_two_ai_nodes_and_counts_no_input_output(tmp_path):
    wf, _ds, projects, _jobs, folder = _service(tmp_path, LITE)
    (folder / "exports" / "m1").mkdir(parents=True)
    (folder / "exports" / "m1" / "native.json").write_text(json.dumps({"task": "detection"}), encoding="utf-8")
    two = wf.validate({"graph": graph(2)})
    assert two["valid"] is True and two["ai_nodes"] == {"used": 2, "allowed": 2, "ok": True}
    three = wf.validate({"graph": graph(3)})
    assert three["valid"] is False and three["ai_nodes"]["ok"] is False and three["ai_nodes"]["used"] == 3
    with pytest.raises(RpcError) as e:  # WorkflowLimitError from the SDK
        wf.save({"name": "สามโมเดล", "graph": graph(3)})
    assert err(e) == WORKFLOW_LIMIT
    with pytest.raises(RpcError) as e:
        wf.run({"graph": graph(3)})
    assert err(e) == WORKFLOW_LIMIT
    with pytest.raises(RpcError) as e:
        wf.run({"graph": graph(1, export="missing")})
    assert err(e) == WORKFLOW_INVALID and e.value.data["problems"][0]["code"] == "model_missing"
    # Lite has no versioning: saving again replaces version 1
    assert wf.save({"name": "ตรวจชิ้นงาน", "graph": graph(1)})["version"] == 1
    assert wf.save({"name": "ตรวจชิ้นงาน", "graph": graph(2), "new_version": True})["version"] == 1
    assert wf.list({})["workflows"][0]["ai_nodes"] == 2
    projects.close({})


def test_workflows_need_the_workflow_feature(tmp_path):
    wf, _ds, projects, _jobs, _folder = _service(tmp_path, {**FULL, "forge.workflow.enabled": False})
    with pytest.raises(RpcError):
        wf.save({"name": "x", "graph": graph()})
    assert wf.validate({"graph": graph()})["ai_nodes"]["ok"] is False
    projects.close({})


def test_versions_are_kept_with_the_versioning_feature(tmp_path):
    wf, _ds, projects, _jobs, _folder = _service(tmp_path, PRO)
    a = wf.save({"name": "flow", "graph": graph(1)})
    b = wf.save({"name": "flow", "graph": graph(3), "new_version": True})
    assert (a["version"], b["version"]) == (1, 2)
    assert [v["version"] for v in wf.versions({"name": "flow"})["versions"]] == [2, 1]
    assert len(wf.get({"id": a["id"]})["graph"]["nodes"]) == 3
    listed = wf.list({})["workflows"]
    assert listed[0]["version"] == 2 and listed[0]["versions"] == 2
    assert wf.delete({"name": "flow"})["removed"] == 2
    projects.close({})


@needs_engine
def test_run_and_preview_with_a_real_model(tmp_path):
    tr, ds, projects, jobs, folder, _shapes, _cid = shape_project(tmp_path, "detection", n=8)
    assert wait(jobs, tr.start({"epochs": 1, "batch_size": 2, "image_size": 96})["job_id"], timeout=600)["status"] \
        == "completed"
    model = tr.runs({})["runs"][0]["model"]
    assert wait(jobs, tr.export({"model_id": model["id"]})["job_id"], timeout=300)["status"] == "completed"
    name = tr.exports({})["exports"][0]["name"]
    lic = Licence(status(entitlements={**PRO, "forge.training.queue": True}))
    projects._license_status = lic
    wf = WorkflowService(projects, jobs, tr, licence_check(lic))
    g = graph(2, export=name, crop=True)
    g["nodes"][1]["config"]["threshold"] = 0.05
    g["nodes"][2]["config"]["threshold"] = 0.05
    started = wf.run({"graph": g, "name": "ตัวอย่าง", "debug": True, "limit": 3})
    assert started["images"] == 3
    done = wait(jobs, started["job_id"], timeout=600)
    assert done["status"] == "completed", done
    r = done["result"]
    assert r["files"] == ["out.csv", "out-summary.csv"]
    assert [t["kind"] for t in r["trace"]] == ["input", "model", "model", "output"]
    assert "samples" in r["trace"][1]
    with (folder / r["folder"] / "out.csv").open(encoding="utf-8-sig") as f:
        assert next(csv.reader(f))[:3] == ["image", "step", "node"]
    assert not list((folder / "cache").glob("workflow-*"))
    # BT-04.06.18: every processed picture has a row in the summary, even with nothing found
    m = r["measures"]["out"]
    assert m["images"] == 3 and len(m["rows"]) == 3
    with (folder / r["folder"] / "out-summary.csv").open(encoding="utf-8-sig") as f:
        rows = list(csv.reader(f))
    assert rows[0][:2] == ["image", "objects"]
    assert rows[0][-3:] == ["area_px", "area_percent", "mean_score"]
    assert len(rows) == 4

    first = ds.list_images({"limit": 1})["items"][0]["id"]
    prev = wait(jobs, wf.preview({"graph": g, "image_id": first})["job_id"], timeout=300)
    assert prev["status"] == "completed", prev
    assert prev["result"]["image_id"] == first and prev["result"]["debug"] is True
    assert prev["result"]["measures"]["out"]["images"] == 1
    folder_in = tmp_path / "pics"
    make_images(folder_in, 2, seed=4, size=(96, 72))
    by_folder = wait(jobs, wf.run({"graph": graph(1, export=name), "folder": str(folder_in)})["job_id"],
                     timeout=300)
    assert by_folder["status"] == "completed" and by_folder["result"]["images"] == 2
    assert "samples" not in json.dumps(by_folder["result"]["trace"])  # no debug asked
    projects.close({})
    assert run_import
