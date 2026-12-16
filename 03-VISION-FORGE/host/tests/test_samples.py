"""BT-06.04.08-10: the sample dataset, project and workflow build, and the app can import them. SAMPLE data only."""
from __future__ import annotations

import importlib.util
import json
import sqlite3
from pathlib import Path

from bt_forge_host.backup import verify_backup
from bt_forge_host.dataset_tools import read_coco, read_yolo
from bt_forge_host.workflow import clean_graph

SCRIPT = Path(__file__).resolve().parents[2] / "samples" / "make_samples.py"


def _script():
    spec = importlib.util.spec_from_file_location("make_samples", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_samples_build_and_are_valid(tmp_path):
    mod = _script()
    out = tmp_path / "samples"
    assert mod.main(["--out", str(out), "--images", "12"]) == 0
    det = out / "dataset-shapes-detection"
    yolo = read_yolo(det, mod.CLASSES)
    coco = read_coco(det / "annotations.coco.json")
    assert len(yolo) == 12 and len(coco) == 12
    assert sum(len(v) for v in yolo.values()) == sum(len(v) for v in coco.values()) > 0
    cls = out / "dataset-shapes-classification"
    assert sorted(p.name for p in cls.iterdir()) == sorted(mod.CLASSES)
    assert sum(1 for _ in cls.rglob("*.png")) == 12

    wf = json.loads((out / "workflow-sample.json").read_text(encoding="utf-8"))
    assert clean_graph(wf["graph"])["nodes"][1]["config"]["classes"] == mod.CLASSES

    archive = next(out.glob("*.zip"))
    verify_backup(archive)
    import zipfile

    with zipfile.ZipFile(archive) as zf, sqlite3.connect(":memory:") as _:
        db = tmp_path / "project.db"
        db.write_bytes(zf.read(next(n for n in zf.namelist() if n.endswith("project.db"))))
    with sqlite3.connect(db) as c:
        assert c.execute("SELECT COUNT(*) FROM image").fetchone()[0] == 12
        assert {r[0] for r in c.execute("SELECT name FROM class")} == set(mod.CLASSES)
        assert c.execute("SELECT name FROM workflow").fetchone()[0] == "Sample - count shapes"
        assert "ตัวอย่าง" in c.execute("SELECT name FROM project").fetchone()[0]


def test_same_seed_same_pictures(tmp_path):
    mod = _script()
    a, b = tmp_path / "a", tmp_path / "b"
    mod.main(["--out", str(a), "--images", "5", "--no-project"])
    mod.main(["--out", str(b), "--images", "5", "--no-project"])
    for f in (a / "dataset-shapes-detection" / "images").iterdir():
        assert f.read_bytes() == (b / "dataset-shapes-detection" / "images" / f.name).read_bytes()
