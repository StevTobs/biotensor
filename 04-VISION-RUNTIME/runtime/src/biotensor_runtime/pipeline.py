"""preprocess (manifest.input) → model → decode (manifest.output.decoder) → results (RUNTIME_ARCHITECTURE §3).

All values come from the manifest; nothing is hard-coded per model, so Forge and Runtime use the same rules:
- softmax: logits [B, C] → top classes
- detr-boxes(-masks): pred_logits [B, Q, C+1] (last column = no object), pred_boxes [B, Q, 4] cxcywh normalised,
  pred_masks [B, Q, h, w] (logits, or probabilities when output.mask_activation = "none")
"""

from __future__ import annotations

from typing import Any

import numpy as np
from PIL import Image

from biotensor_runtime.errors import RuntimeErrorCode, RuntimeFailure

Image.MAX_IMAGE_PIXELS = 100_000_000  # refuse decompression bombs (~10k x 10k)


def open_picture(data: bytes | str | Any) -> Image.Image:
    """Picture from bytes, a path or an already decoded RGB numpy array (H, W, 3)."""
    import io

    try:
        if isinstance(data, np.ndarray):
            return Image.fromarray(data)
        im = Image.open(io.BytesIO(data) if isinstance(data, bytes | bytearray) else data)
        im.load()
        return im
    except (OSError, ValueError, Image.DecompressionBombError):
        raise RuntimeFailure(RuntimeErrorCode.PICTURE_UNREADABLE, "The picture could not be read.") from None


def preprocess(im: Image.Image, spec: dict[str, Any], layout: str) -> np.ndarray:
    w, h = spec["width"], spec["height"]
    mode = "L" if spec["channels"] == 1 else "RGB"
    resize = spec.get("resize", "stretch")
    im = im.convert(mode)
    if resize == "stretch":
        im = im.resize((w, h), Image.Resampling.BILINEAR)
    elif resize == "center-crop":
        s = max(w / im.width, h / im.height)
        im = im.resize((max(w, round(im.width * s)), max(h, round(im.height * s))), Image.Resampling.BILINEAR)
        left, top = (im.width - w) // 2, (im.height - h) // 2
        im = im.crop((left, top, left + w, top + h))
    else:  # letterbox: keep aspect ratio, pad with black, picture at the top-left (box decoding below matches)
        s = min(w / im.width, h / im.height)
        small = im.resize((max(1, round(im.width * s)), max(1, round(im.height * s))), Image.Resampling.BILINEAR)
        im = Image.new(mode, (w, h))
        im.paste(small, (0, 0))
    x = np.asarray(im, dtype=np.float32)
    x = x[:, :, None] if x.ndim == 2 else x
    if spec["color_order"] == "BGR":
        x = x[:, :, ::-1]
    n = spec["normalize"]
    c = x.shape[2]
    mean, std = np.asarray(n["mean"], dtype=np.float32)[:c], np.asarray(n["std"], dtype=np.float32)[:c]
    x = (x * n["scale"] - mean) / std
    if layout == "NCHW":
        x = x.transpose(2, 0, 1)
    return np.ascontiguousarray(x[None], dtype=np.float32)


def _softmax(x: np.ndarray) -> np.ndarray:
    e = np.exp(x - x.max(-1, keepdims=True))
    return e / e.sum(-1, keepdims=True)


def _rle(mask: np.ndarray) -> dict[str, Any]:
    """Row-major run lengths, first run = background (same format as Vision Forge annotations)."""
    flat = mask.astype(np.uint8).reshape(-1)
    change = np.flatnonzero(np.diff(flat)) + 1
    counts = np.diff(np.concatenate(([0], change, [flat.size]))).tolist()
    if flat.size and flat[0] == 1:
        counts = [0, *counts]
    return {"size": [int(mask.shape[0]), int(mask.shape[1])], "counts": [int(c) for c in counts]}


def _geometry(spec: dict[str, Any], w0: int, h0: int) -> tuple[float, float]:
    """Picture pixels covered by the model input (letterbox leaves padding on the right / bottom)."""
    if spec.get("resize") == "letterbox":
        s = min(spec["width"] / w0, spec["height"] / h0)
        return spec["width"] / s, spec["height"] / s
    return float(w0), float(h0)


def decode(
    manifest: dict[str, Any],
    out: dict[str, np.ndarray],
    w0: int,
    h0: int,
    *,
    threshold: float | None = None,
    top_k: int = 5,
    masks: bool = True,
) -> list[dict[str, Any]]:
    names = {c["id"]: c["name"] for c in manifest["classes"]}
    output = manifest["output"]
    if output["decoder"] == "softmax":
        p = _softmax(out["logits"][0].astype(np.float64))
        order = np.argsort(-p)[:top_k]
        return [{"class_id": int(i), "class_name": names[int(i)], "score": round(float(p[i]), 6)} for i in order]
    thr = output.get("score_threshold", 0.5) if threshold is None else threshold
    probs = _softmax(out["pred_logits"][0].astype(np.float64))[:, :-1]
    scores, labels = probs.max(-1), probs.argmax(-1)
    keep = np.nonzero(scores >= thr)[0]
    keep = keep[np.argsort(-scores[keep], kind="stable")][: output.get("max_detections", 100)]
    gw, gh = _geometry(manifest["input"], w0, h0)
    results = []
    for q in keep:
        cx, cy, bw, bh = (float(v) for v in out["pred_boxes"][0][q])
        x0, y0 = max(0.0, (cx - bw / 2) * gw), max(0.0, (cy - bh / 2) * gh)
        x1, y1 = min(float(w0), (cx + bw / 2) * gw), min(float(h0), (cy + bh / 2) * gh)
        r: dict[str, Any] = {
            "class_id": int(labels[q]),
            "class_name": names[int(labels[q])],
            "score": round(float(scores[q]), 6),
            "box": [round(x0, 1), round(y0, 1), round(max(0.0, x1 - x0), 1), round(max(0.0, y1 - y0), 1)],
        }
        if "pred_masks" in out and masks:
            m = out["pred_masks"][0][q].astype(np.float32)
            if output.get("mask_activation", "sigmoid") == "sigmoid":
                m = 1 / (1 + np.exp(-m))
            # mask grid covers the model input; crop the part that is picture (letterbox) and resize to picture size
            mh, mw = m.shape
            cw, ch = round(mw * min(1.0, w0 / gw)), round(mh * min(1.0, h0 / gh))
            grid = Image.fromarray(m[: max(1, ch), : max(1, cw)])
            full = np.asarray(grid.resize((w0, h0), Image.Resampling.BILINEAR)) > 0.5
            r["mask_rle"] = _rle(full)
            r["mask_area"] = round(float(full.mean()), 6)
        results.append(r)
    return results
