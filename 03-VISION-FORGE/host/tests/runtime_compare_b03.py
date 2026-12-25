"""B-03 cross-product check, run with Vision Runtime's Python: open a Forge-built .btpkg with the Runtime and
compare its results with the Forge engine's own `predict` on the native export, picture by picture.

argv: <package.btpkg> <native export dir> <engine python> <engine dir> <threshold> <picture>...
Prints one JSON line: {"ok": bool, "pictures": n, "compared": n, "problems": [...], "max_score_diff": x, ...}.
Tolerances (B03 plan §8): score 1e-4, box 1 px (the Runtime rounds boxes to 0.1 px), mask IoU 0.99, same top-1
class. Detections within 1e-3 of the threshold may fall on either side and are not counted.
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from biotensor_runtime.loader import load_package
from PIL import Image

SCORE, BOX, IOU, EDGE = 1e-4, 1.0, 0.99, 1e-3


def rle_mask(rle: dict) -> np.ndarray:
    h, w = rle["size"]
    flat = np.zeros(h * w, dtype=bool)
    pos, val = 0, False
    for n in rle["counts"]:
        flat[pos:pos + n] = val
        pos, val = pos + n, not val
    return flat


def engine_predict(eng_py: str, eng_dir: str, native: str, picture: str, thr: float) -> dict:
    out = subprocess.run([eng_py, "-m", "biotensor_engine.cli", "predict", "--artifact", native, "--image", picture,  # noqa: S603
                          "--threshold", str(thr)], cwd=eng_dir, capture_output=True, text=True, check=False)
    events = [json.loads(line) for line in out.stdout.splitlines() if line.startswith("{")]
    res = [e for e in events if e.get("event") == "result"]
    if not res:
        raise RuntimeError(f"engine predict failed: {out.stdout[-300:]} {out.stderr[-300:]}")
    return res[-1]


def main() -> None:
    pkg, native, eng_py, eng_dir, thr = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], float(sys.argv[5])
    pictures = sys.argv[6:]
    model = load_package(Path(pkg), device="cpu")
    task = model.manifest["task"]
    problems: list[str] = []
    stats = {"max_score_diff": 0.0, "max_box_diff": 0.0, "min_mask_iou": 1.0, "detections": 0}
    try:
        for pic in pictures:
            name = Path(pic).name[:12]
            rt = model.infer(Image.open(pic).convert("RGB"), threshold=thr if task != "classification" else None)
            fg = engine_predict(eng_py, eng_dir, native, pic, thr)
            if task == "classification":
                a, b = rt["results"], fg["predictions"]
                if a[0]["class_id"] != b[0]["class_id"]:
                    problems.append(f"{name}: top-1 {a[0]['class_id']} vs {b[0]['class_id']}")
                for x in a:
                    y = next((p for p in b if p["class_id"] == x["class_id"]), None)
                    if y is not None:
                        d = abs(x["score"] - y["score"])
                        stats["max_score_diff"] = max(stats["max_score_diff"], d)
                        if d > SCORE:
                            problems.append(f"{name}: class {x['class_id']} score {x['score']} vs {y['score']}")
                continue
            a = [d for d in rt["results"] if abs(d["score"] - thr) > EDGE]
            b = [d for d in fg["detections"] if abs(d["score"] - thr) > EDGE]
            if len(a) != len(b):
                problems.append(f"{name}: {len(a)} detections in the Runtime vs {len(b)} in Forge")
                continue
            used: set[int] = set()
            for x in a:
                cands = [(max(abs(p - q) for p, q in zip(x["box"], y["box"], strict=True)), j)
                         for j, y in enumerate(b) if j not in used and y["class_id"] == x["class_id"]]
                if not cands:
                    problems.append(f"{name}: no Forge detection of class {x['class_id']}")
                    continue
                dbox, j = min(cands)
                used.add(j)
                y = b[j]
                dscore = abs(x["score"] - y["score"])
                stats["max_score_diff"] = max(stats["max_score_diff"], dscore)
                stats["max_box_diff"] = max(stats["max_box_diff"], dbox)
                stats["detections"] += 1
                if dscore > SCORE or dbox > BOX:
                    problems.append(f"{name}: score diff {dscore:.2e}, box diff {dbox:.2f} px")
                if task == "instance-segmentation":
                    ma, mb = rle_mask(x["mask_rle"]), rle_mask(y["mask"])
                    union = int((ma | mb).sum())
                    iou = 1.0 if union == 0 else int((ma & mb).sum()) / union
                    stats["min_mask_iou"] = min(stats["min_mask_iou"], iou)
                    if iou < IOU:
                        problems.append(f"{name}: mask IoU {iou:.4f}")
    finally:
        model.close()
    print(json.dumps({"ok": not problems, "task": task, "pictures": len(pictures), "problems": problems[:20],
                      "backend": model.runner.name, **stats}))


if __name__ == "__main__":
    main()
