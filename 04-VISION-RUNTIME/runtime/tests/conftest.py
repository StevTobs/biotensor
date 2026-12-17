"""Test packages built from tiny hand-written ONNX graphs (no PyTorch, no real model: TEST DATA ONLY).

Their answers are known in advance:
- classification (classes red/green/blue): logits = 5 x mean colour → a red picture is "red".
- detection / instance-segmentation (classes red/green, 2 queries): query 0 scores "red" by the red share of the
  picture, query 1 scores "green"; boxes are fixed ([0.5,0.5,0.5,0.5] and [0.25,0.25,0.2,0.2] cxcywh); the mask of
  query 0 is the red channel (x10, logits), of query 1 the green channel.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import onnx
import pytest
from biotensor_package import file_entry, generate_private_key, sign, write_package
from onnx import TensorProto, helper, numpy_helper
from PIL import Image

SIZE = 16
CLASSES = {"classification": ["red", "green", "blue"], "detection": ["red", "green"], "instance-segmentation": ["red", "green"]}
BOXES = np.array([[[0.5, 0.5, 0.5, 0.5], [0.25, 0.25, 0.2, 0.2]]], dtype=np.float32)


def _graph(task: str) -> onnx.ModelProto:
    x = helper.make_tensor_value_info("images", TensorProto.FLOAT, ["N", 3, SIZE, SIZE])
    nodes = [helper.make_node("ReduceMean", ["images", "axes"], ["mean4"], keepdims=0)]
    inits = [numpy_helper.from_array(np.array([2, 3], dtype=np.int64), "axes")]
    if task == "classification":
        inits.append(numpy_helper.from_array(5 * np.eye(3, dtype=np.float32), "W"))
        nodes.append(helper.make_node("MatMul", ["mean4", "W"], ["logits"]))
        outs = [helper.make_tensor_value_info("logits", TensorProto.FLOAT, ["N", 3])]
    else:
        q, c = 2, 2
        w = np.zeros((3, q * (c + 1)), dtype=np.float32)
        w[0, 0 * (c + 1) + 0] = 8.0  # query 0, class red  <- red share
        w[1, 1 * (c + 1) + 1] = 8.0  # query 1, class green <- green share
        inits += [
            numpy_helper.from_array(w, "W"),
            numpy_helper.from_array(np.array([-1, q, c + 1], dtype=np.int64), "shape"),
            numpy_helper.from_array(BOXES, "boxes"),
            numpy_helper.from_array(np.zeros((1, 1, 1), np.float32), "zero"),
        ]
        nodes += [
            helper.make_node("MatMul", ["mean4", "W"], ["flat"]),
            helper.make_node("Reshape", ["flat", "shape"], ["pred_logits"]),
            helper.make_node("ReduceSum", ["pred_logits", "axes12"], ["anchor"], keepdims=1),
            helper.make_node("Mul", ["anchor", "zero"], ["anchor0"]),
            helper.make_node("Add", ["anchor0", "boxes"], ["pred_boxes"]),
        ]
        inits.append(numpy_helper.from_array(np.array([1, 2], dtype=np.int64), "axes12"))
        outs = [
            helper.make_tensor_value_info("pred_logits", TensorProto.FLOAT, ["N", q, c + 1]),
            helper.make_tensor_value_info("pred_boxes", TensorProto.FLOAT, ["N", q, 4]),
        ]
        if task == "instance-segmentation":
            k = np.zeros((q, 3, 1, 1), dtype=np.float32)
            k[0, 0], k[1, 1] = 20.0, 20.0
            inits += [numpy_helper.from_array(k, "K"), numpy_helper.from_array(np.full((q,), -10.0, np.float32), "B")]
            nodes += [
                helper.make_node("AveragePool", ["images"], ["pooled"], kernel_shape=[4, 4], strides=[4, 4]),
                helper.make_node("Conv", ["pooled", "K", "B"], ["pred_masks"]),
            ]
            outs.append(helper.make_tensor_value_info("pred_masks", TensorProto.FLOAT, ["N", q, SIZE // 4, SIZE // 4]))
    m = helper.make_model(helper.make_graph(nodes, task, [x], outs, inits), opset_imports=[helper.make_opsetid("", 18)])
    m.ir_version = 8
    onnx.checker.check_model(m, full_check=True)
    return m


def build_package(
    tmp: Path,
    task: str,
    *,
    name: str = "pkg.btpkg",
    openvino: bool = False,
    tensorrt_ep: bool = False,
    requires: list[str] | None = None,
    key: Any = None,
    resize: str = "stretch",
) -> Path:
    work = tmp / f"parts-{uuid.uuid4().hex[:6]}"
    work.mkdir(parents=True)
    onnx_path = work / "model.onnx"
    onnx.save(_graph(task), onnx_path)
    outputs = ["logits"] if task == "classification" else ["pred_logits", "pred_boxes"] + (["pred_masks"] if "seg" in task else [])
    files = {"models/model-fp32.onnx": onnx_path}
    models: list[dict[str, Any]] = [
        {
            **file_entry("models/model-fp32.onnx", onnx_path),
            "format": "onnx",
            "precision": "fp32",
            "opset": 18,
            "input_name": "images",
            "outputs": outputs,
        }
    ]
    if tensorrt_ep:  # BT-05.01.03: TensorRT EP graph, an .onnx file with format tensorrt and target 'ep'
        files["models/model-trt.onnx"] = onnx_path
        models.insert(
            0,
            {
                **file_entry("models/model-trt.onnx", onnx_path),
                "format": "tensorrt",
                "precision": "fp32",
                "target": "ep",
                "input_name": "images",
                "outputs": outputs,
            },
        )
    if openvino:
        import openvino as ov

        xml = work / "model.xml"
        ov.save_model(ov.convert_model(str(onnx_path)), str(xml), compress_to_fp16=False)
        files["models/model-ov.xml"], files["models/model-ov.bin"] = xml, work / "model.bin"
        models.insert(
            0,
            {
                **file_entry("models/model-ov.xml", xml),
                "format": "openvino",
                "precision": "fp32",
                "outputs": outputs,
                "files": [file_entry("models/model-ov.bin", work / "model.bin")],
            },
        )
    decoder = {"classification": "softmax", "detection": "detr-boxes", "instance-segmentation": "detr-boxes-masks"}[task]
    output: dict[str, Any] = {"decoder": decoder, "score_threshold": 0.5}
    if task != "classification":
        output.update(box_format="cxcywh-normalized", max_detections=100)
    if "seg" in task:
        output["mask_activation"] = "sigmoid"
    manifest: dict[str, Any] = {
        "format": "btpkg",
        "format_version": "1.1",
        "package_id": str(uuid.uuid4()),
        "name": f"test {task} (synthetic)",
        "version": "1.0.0",
        "description": "TEST DATA ONLY - hand-written graph, not a trained model",
        "task": task,
        "created_at": datetime.now(UTC).isoformat(),
        "created_by": {"app": "vision-forge", "app_version": "test", "edition": "professional"},
        "classes": [{"id": i, "name": n} for i, n in enumerate(CLASSES[task])],
        "input": {
            "width": SIZE,
            "height": SIZE,
            "channels": 3,
            "color_order": "RGB",
            "layout": "NCHW",
            "resize": resize,
            "normalize": {"scale": 1 / 255, "mean": [0, 0, 0], "std": [1, 1, 1]},
        },
        "output": output,
        "models": models,
        "runtime": {"min_version": "0.1.0", **({"requires": requires} if requires else {})},
    }
    if key is not None:
        manifest = sign(manifest, key)
    out = tmp / name
    write_package(manifest, files, out)
    return out


def picture(color: tuple[int, int, int], size: tuple[int, int] = (100, 80)) -> Image.Image:
    return Image.new("RGB", size, color)


@pytest.fixture
def make_pkg(tmp_path: Path):
    def make(task: str, **kw: Any) -> Path:
        kw.setdefault("name", f"{task}-{uuid.uuid4().hex[:6]}.btpkg")
        return build_package(tmp_path, task, **kw)

    return make


@pytest.fixture
def signing_key() -> Any:
    return generate_private_key()
