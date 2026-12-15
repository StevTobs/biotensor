"""BIOTENSOR model package: run the ONNX model with Python (BT-05.01.15 example).

Unzip the .btpkg (it is a zip file), then from the unzipped folder:

    pip install onnxruntime numpy pillow
    python examples/infer_onnx.py picture.jpg [more pictures...] [--threshold 0.5]

Everything the model needs (input size, normalisation, class names, how to read the outputs) comes from
manifest.json, so this script works for every package. It prints one JSON line per picture in the same shape
as Vision Runtime's API: {"image", "width", "height", "results": [{"class_id", "class_name", "score", "box"?,
"mask_area"?}]} with boxes in pixels as [x, y, width, height]. It runs only on this computer.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from PIL import Image

HERE = Path(__file__).resolve().parent.parent


def load_manifest() -> dict:
    manifest = json.loads((HERE / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("format") != "btpkg" or not str(manifest.get("format_version", "")).startswith("1."):
        sys.exit("manifest.json is not a BIOTENSOR model package version 1.x")
    return manifest


def pick_model(manifest: dict) -> dict:
    onnx_models = [m for m in manifest["models"] if m["format"] == "onnx"]
    if not onnx_models:
        sys.exit("This package has no ONNX model.")
    best = sorted(onnx_models, key=lambda m: {"fp32": 0, "fp16": 1, "int8": 2}[m["precision"]])[0]
    path = HERE / best["path"]
    if hashlib.sha256(path.read_bytes()).hexdigest() != best["sha256"]:
        sys.exit(f"{best['path']} does not match the SHA-256 in manifest.json (damaged or changed).")
    return best


def preprocess(path: Path, spec: dict, layout: str) -> tuple[np.ndarray, int, int]:
    with Image.open(path) as im:
        w0, h0 = im.size
        im = im.convert("L" if spec["channels"] == 1 else "RGB").resize((spec["width"], spec["height"]), Image.BILINEAR)
        x = np.asarray(im, dtype=np.float32)
    x = x[:, :, None] if x.ndim == 2 else x
    if spec["color_order"] == "BGR":
        x = x[:, :, ::-1]
    n = spec["normalize"]
    x = (x * n["scale"] - np.array(n["mean"], dtype=np.float32)) / np.array(n["std"], dtype=np.float32)
    x = x.transpose(2, 0, 1) if layout == "NCHW" else x
    return np.ascontiguousarray(x[None], dtype=np.float32), w0, h0


def softmax(x: np.ndarray) -> np.ndarray:
    e = np.exp(x - x.max(-1, keepdims=True))
    return e / e.sum(-1, keepdims=True)


def decode(manifest: dict, out: dict, w0: int, h0: int, threshold: float) -> list[dict]:
    names = {c["id"]: c["name"] for c in manifest["classes"]}
    decoder = manifest["output"]["decoder"]
    if decoder == "softmax":
        p = softmax(out["logits"][0])
        order = np.argsort(-p)[:5]
        return [{"class_id": int(i), "class_name": names[int(i)], "score": round(float(p[i]), 6)} for i in order]
    probs = softmax(out["pred_logits"][0])[:, :-1]  # last column = no object
    scores, labels = probs.max(-1), probs.argmax(-1)
    keep = np.nonzero(scores >= threshold)[0]
    keep = keep[np.argsort(-scores[keep])][: manifest["output"].get("max_detections", 100)]
    results = []
    for q in keep:
        cx, cy, bw, bh = out["pred_boxes"][0][q]
        r = {
            "class_id": int(labels[q]),
            "class_name": names[int(labels[q])],
            "score": round(float(scores[q]), 6),
            "box": [
                round(float((cx - bw / 2) * w0), 1),
                round(float((cy - bh / 2) * h0), 1),
                round(float(bw * w0), 1),
                round(float(bh * h0), 1),
            ],
        }
        if "pred_masks" in out:
            m = out["pred_masks"][0][q]
            if manifest["output"].get("mask_activation", "sigmoid") == "sigmoid":
                m = 1 / (1 + np.exp(-m))
            r["mask_area"] = round(float((m > 0.5).mean()), 6)  # share of the picture covered by the mask
        results.append(r)
    return results


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("pictures", nargs="+", type=Path)
    ap.add_argument("--threshold", type=float, default=None, help="minimum score (detection); default from manifest")
    args = ap.parse_args()
    manifest = load_manifest()
    model = pick_model(manifest)
    threshold = args.threshold if args.threshold is not None else manifest["output"].get("score_threshold", 0.5)
    session = ort.InferenceSession(str(HERE / model["path"]), providers=["CPUExecutionProvider"])
    input_name = model.get("input_name", session.get_inputs()[0].name)
    output_names = [o.name for o in session.get_outputs()]
    layout = model.get("layout", manifest["input"]["layout"])
    for path in args.pictures:
        x, w0, h0 = preprocess(path, manifest["input"], layout)
        out = dict(zip(output_names, session.run(None, {input_name: x}), strict=True))
        print(
            json.dumps(
                {"image": path.name, "width": w0, "height": h0, "results": decode(manifest, out, w0, h0, threshold)},
                ensure_ascii=False,
            )
        )


if __name__ == "__main__":
    main()
