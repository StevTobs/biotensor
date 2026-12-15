"""BT-05.01.01 functional, numerical, negative, hardware tests. Scenario numbers follow the task brief (S01-S38)."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path

import pytest
import torch
from conftest import TASKS
from fixtures.architectures import CLASSES, INPUT, save_checkpoint, train_synthetic
from safetensors.torch import load_file, save_file

from biotensor_engine.errors import EngineError, ExportErrorCode
from biotensor_engine.export import (
    ExportOptions,
    ExportRequest,
    Tolerance,
    compare_outputs,
    export_native,
    load_native,
    make_reference_inputs,
)
from biotensor_engine.export import native as native_mod
from biotensor_engine.models import ArchitectureRegistry

MakeRequest = Callable[..., ExportRequest]


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def leftovers(folder: Path) -> list[str]:
    return [p.name for p in folder.iterdir() if ".export-" in p.name]


def expect(code: ExportErrorCode, fn: Callable[[], object]) -> EngineError:
    with pytest.raises(EngineError) as info:
        fn()
    assert info.value.code == code, info.value
    return info.value


def infer(model: torch.nn.Module, x: torch.Tensor) -> dict[str, torch.Tensor]:
    with torch.inference_mode():
        return dict(model(x))


# ------------------------------------------------------------------ functional (S01-S08)


@pytest.mark.parametrize("task", TASKS)
def test_s01_s03_export_valid_model(task: str, make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    req = make_request(task)
    result = export_native(req, registry)

    assert result.artifact_dir == req.output_dir / req.name
    assert sorted(p.name for p in result.artifact_dir.iterdir()) == ["export_report.json", "model.safetensors", "native.json"]
    report = json.loads((result.artifact_dir / "export_report.json").read_text(encoding="utf-8"))
    assert report["status"] == "passed" and report == result.report
    assert all(c["passed"] for c in report["checks"]), [c for c in report["checks"] if not c["passed"]]
    desc = json.loads((result.artifact_dir / "native.json").read_text(encoding="utf-8"))
    assert desc["format"] == "biotensor-native" and desc["framework"] == "pytorch" and desc["task"] == task
    assert desc["framework_version"] == torch.__version__
    if task != "classification":  # the comparison must have compared real detections, not empty lists
        counts = [c["reference"] for c in report["checks"] if c["name"].endswith("detection_count_match")]
        assert counts and min(counts) > 0
    assert leftovers(req.output_dir) == []


@pytest.mark.parametrize("task", TASKS)
def test_s04_s05_reload_and_reference_inference(task: str, make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    req = make_request(task)
    result = export_native(req, registry)
    native = load_native(result.artifact_dir, registry, device="cpu")
    assert not native.model.training

    original = train_synthetic(task)  # same seed -> same weights as the checkpoint
    x = make_reference_inputs(INPUT, 3, seed=123)  # inputs not used during export
    a, b = infer(original, x), infer(native.model, x)
    assert all(c["passed"] for c in compare_outputs(task, a, b, Tolerance(), 0.25))
    assert result.report["reference_inference"]["shape"] == [2, 3, 32, 32]


def test_s06_export_many_times_without_destroying_previous(make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    first = export_native(make_request(name="model-v1"), registry)
    before = {p.name: sha(p) for p in first.artifact_dir.iterdir()}
    second = export_native(make_request(name="model-v2"), registry)
    expect(ExportErrorCode.OUTPUT_EXISTS, lambda: export_native(make_request(name="model-v1"), registry))
    assert {p.name: sha(p) for p in first.artifact_dir.iterdir()} == before
    assert second.artifact_dir.is_dir()


@pytest.mark.parametrize("task", TASKS)
def test_s07_original_checkpoint_not_modified(task: str, make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    req = make_request(task)
    digest, mtime = sha(req.checkpoint), req.checkpoint.stat().st_mtime_ns
    result = export_native(req, registry)
    assert sha(req.checkpoint) == digest and req.checkpoint.stat().st_mtime_ns == mtime
    assert {c["name"]: c["passed"] for c in result.report["checks"]}["source_checkpoint_unchanged"]


@pytest.mark.parametrize("task", TASKS)
def test_s08_reload_after_process_restart(
    task: str, make_request: MakeRequest, registry: ArchitectureRegistry, tmp_path: Path
) -> None:
    result = export_native(make_request(task), registry)
    x = make_reference_inputs(INPUT, 2, seed=7)
    save_file({"x": x}, str(tmp_path / "in.safetensors"))
    worker = Path(__file__).parent / "reload_worker.py"
    env = {**os.environ, "PYTHONPATH": str(Path(__file__).parents[1])}
    proc = subprocess.run(
        [
            sys.executable,
            str(worker),
            str(result.artifact_dir),
            str(tmp_path / "in.safetensors"),
            str(tmp_path / "out.safetensors"),
        ],
        capture_output=True,
        text=True,
        env=env,
        timeout=300,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr[-2000:]
    fresh = load_file(str(tmp_path / "out.safetensors"))
    expected = infer(train_synthetic(task), x)
    assert all(c["passed"] for c in compare_outputs(task, expected, fresh, Tolerance(), 0.25))


# ------------------------------------------------------------------ numerical (S09-S14)


def _outputs(task: str) -> dict[str, torch.Tensor]:
    return infer(train_synthetic(task), make_reference_inputs(INPUT, 2, seed=1))


def _failed(task: str, ref: dict[str, torch.Tensor], cand: dict[str, torch.Tensor]) -> set[str]:
    return {c["name"] for c in compare_outputs(task, ref, cand, Tolerance(), 0.25) if not c["passed"]}


def test_s09_classification_comparison_detects_differences() -> None:
    ref = _outputs("classification")
    assert _failed("classification", ref, {k: v.clone() for k, v in ref.items()}) == set()
    shifted = {"logits": ref["logits"] + 1e-3}  # softmax-invariant shift: raw differs, probabilities do not
    assert _failed("classification", ref, shifted) == {"raw_close[logits]"}
    swapped = {"logits": ref["logits"].roll(1, dims=-1)}  # same values, different class order
    assert {"raw_close[logits]", "predicted_class_match", "probabilities_close"} <= _failed("classification", ref, swapped)


@pytest.mark.parametrize("task", ["detection", "instance-segmentation"])
def test_s10_detection_box_comparison(task: str) -> None:
    ref = _outputs(task)
    moved = {**ref, "pred_boxes": ref["pred_boxes"] + 1e-3}
    failed = _failed(task, ref, moved)
    assert "raw_close[pred_boxes]" in failed and any(n.endswith("boxes_close") for n in failed)
    within = {**ref, "pred_boxes": ref["pred_boxes"] + 1e-7}
    assert _failed(task, ref, within) == set()


@pytest.mark.parametrize("task", ["detection", "instance-segmentation"])
def test_s11_detection_confidence_and_count_comparison(task: str) -> None:
    ref = _outputs(task)
    logits = ref["pred_logits"].clone()
    logits[..., -1] += 0.05  # raise "no object" slightly: scores drop
    failed = _failed(task, ref, {**ref, "pred_logits": logits})
    assert any(n.endswith("scores_close") or n.endswith("detection_count_match") for n in failed)
    logits = ref["pred_logits"].clone()
    logits[..., -1] += 50.0  # everything becomes "no object": count differs
    assert any(n.endswith("detection_count_match") for n in _failed(task, ref, {**ref, "pred_logits": logits}))


def test_s12_segmentation_mask_comparison() -> None:
    ref = _outputs("instance-segmentation")
    assert any(n.endswith("mask_iou") for n in _failed("instance-segmentation", ref, {**ref, "pred_masks": -ref["pred_masks"]}))
    tiny = {**ref, "pred_masks": ref["pred_masks"] + 1e-8}
    assert _failed("instance-segmentation", ref, tiny) == set()


@pytest.mark.parametrize("task", TASKS)
def test_s13_output_shape_consistency(task: str) -> None:
    ref = _outputs(task)
    key = next(iter(ref))
    bad = {**ref, key: ref[key][:1]}
    assert _failed(task, ref, bad) == {"output_shapes_match"}
    assert _failed(task, ref, {k: v for k, v in list(ref.items())[:-1]} if len(ref) > 1 else {"x": ref[key]}) == {
        "output_keys_match"
    }


@pytest.mark.parametrize("task", TASKS)
def test_s14_repeated_inference_consistency(task: str, make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    report = export_native(make_request(task), registry).report
    repeat = [c for c in report["checks"] if c["name"].startswith("repeat.")]
    assert repeat and all(c["passed"] for c in repeat)
    native = load_native(Path(make_request(task).output_dir) / f"{task}-model", registry)
    x = make_reference_inputs(INPUT, 2, seed=5)
    runs = [infer(native.model, x) for _ in range(3)]
    for r in runs[1:]:
        assert all(c["passed"] for c in compare_outputs(task, runs[0], r, Tolerance(), 0.25))


def test_consistency_failure_blocks_publish(make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    """A model whose output is not reproducible (dropout always on) must not be exported."""

    class Noisy(torch.nn.Module):
        def __init__(self, inner: torch.nn.Module) -> None:
            super().__init__()
            self.inner = inner

        def forward(self, x: torch.Tensor) -> dict[str, torch.Tensor]:
            return {"logits": torch.nn.functional.dropout(self.inner(x)["logits"], 0.5, training=True)}

        def load_state_dict(self, state, strict=True, assign=False):  # type: ignore[no-untyped-def,override]
            return self.inner.load_state_dict(state, strict=strict, assign=assign)

        def state_dict(self, *args, **kwargs):  # type: ignore[no-untyped-def,override]
            return self.inner.state_dict(*args, **kwargs)

    from biotensor_engine.models import ArchitectureSpec

    spec = registry.get("test-tiny-classifier")
    noisy = ArchitectureRegistry([ArchitectureSpec("test-tiny-classifier", "classification", lambda c: Noisy(spec.build(c)))])
    req = make_request()
    err = expect(ExportErrorCode.CONSISTENCY_FAILED, lambda: export_native(req, noisy))
    assert err.report is not None and err.report["status"] == "failed"
    assert not (req.output_dir / req.name).exists() and leftovers(req.output_dir) == []


# ------------------------------------------------------------------ negative (S15-S24)


def test_s15_missing_checkpoint(make_request: MakeRequest, registry: ArchitectureRegistry, tmp_path: Path) -> None:
    req = make_request(checkpoint=tmp_path / "nope.pt")
    expect(ExportErrorCode.CHECKPOINT_NOT_FOUND, lambda: export_native(req, registry))
    assert list(req.output_dir.iterdir()) == []


@pytest.mark.parametrize("kind", ["truncated", "random", "empty", "bad-zip-member", "bad-safetensors"])
def test_s16_corrupted_checkpoint(kind: str, make_request: MakeRequest, registry: ArchitectureRegistry, tmp_path: Path) -> None:
    good = make_request().checkpoint.read_bytes()
    data = {
        "truncated": good[: len(good) // 2],
        "random": os.urandom(4096),
        "empty": b"",
        "bad-zip-member": good[:200] + bytes(b ^ 0xFF for b in good[200:600]) + good[600:],
        "bad-safetensors": (100).to_bytes(8, "little") + b'{"a": {"dtype": "F32", "shape": [99999], "data_offsets": [0, 4]}}',
    }[kind]
    bad = tmp_path / "bad.pt"
    bad.write_bytes(data)
    req = make_request(checkpoint=bad)
    with pytest.raises(EngineError) as info:
        export_native(req, registry)
    # a damaged pickle stream inside the zip can also trip the weights-only unpickler: refused either way
    allowed = (
        {ExportErrorCode.CHECKPOINT_UNREADABLE, ExportErrorCode.UNSAFE_CONTENT}
        if kind == "bad-zip-member"
        else {ExportErrorCode.CHECKPOINT_UNREADABLE}
    )
    assert info.value.code in allowed, info.value
    assert list(req.output_dir.iterdir()) == []


def test_s17_unsupported_framework(make_request: MakeRequest, registry: ArchitectureRegistry, tmp_path: Path) -> None:
    expect(ExportErrorCode.UNSUPPORTED_FRAMEWORK, lambda: export_native(make_request(framework="tensorflow"), registry))
    ckpt = tmp_path / "tf.pt"
    torch.save({"framework": "tensorflow", "model_state": train_synthetic("classification").state_dict()}, ckpt)
    expect(ExportErrorCode.UNSUPPORTED_FRAMEWORK, lambda: export_native(make_request(checkpoint=ckpt), registry))


def test_s18_unsupported_architecture(
    make_request: MakeRequest, registry: ArchitectureRegistry, checkpoints: dict[str, Path]
) -> None:
    expect(ExportErrorCode.UNSUPPORTED_ARCHITECTURE, lambda: export_native(make_request(architecture="resnet50"), registry))
    expect(ExportErrorCode.UNSUPPORTED_TASK, lambda: export_native(replace(make_request(), task="pose-estimation"), registry))
    # task and architecture disagree
    expect(
        ExportErrorCode.UNSUPPORTED_TASK,
        lambda: export_native(make_request("classification", architecture="test-tiny-detr"), registry),
    )
    # checkpoint from another architecture
    req = make_request("classification", checkpoint=checkpoints["detection"])
    expect(ExportErrorCode.INVALID_PARAMETERS, lambda: export_native(req, registry))
    # same architecture, different size
    req = make_request("classification", architecture_config={"num_classes": 3, "width": 16})
    expect(ExportErrorCode.INVALID_PARAMETERS, lambda: export_native(req, registry))


@pytest.mark.parametrize(
    "override",
    [
        {"input": {k: v for k, v in INPUT.items() if k != "width"}},
        {"input": {**INPUT, "channels": 3, "color_order": "GRAY"}},
        {"input": {**INPUT, "normalize": {"scale": 1 / 255, "mean": [0.5], "std": [0.0]}}},
        {"classes": []},
        {"classes": [{"id": 0, "name": "a"}, {"id": 2, "name": "b"}, {"id": 3, "name": "c"}]},
        {"classes": [{"id": 0, "name": "a"}, {"id": 1, "name": "a"}, {"id": 2, "name": "c"}]},
        {"architecture_config": {"width": 8}},
        {"architecture_config": {"num_classes": 5, "width": 8}},
        {"architecture_config": {"num_classes": 3, "width": float("nan")}},
        {"device": "tpu"},
    ],
)
def test_s19_missing_required_configuration(
    override: dict[str, object], make_request: MakeRequest, registry: ArchitectureRegistry
) -> None:
    req = make_request(**override)
    expect(ExportErrorCode.INVALID_CONFIGURATION, lambda: export_native(req, registry))
    assert list(req.output_dir.iterdir()) == []


def test_s19_nan_weights_rejected(make_request: MakeRequest, registry: ArchitectureRegistry, tmp_path: Path) -> None:
    model = train_synthetic("classification")
    with torch.no_grad():
        model.head.weight[0, 0] = float("nan")
    ckpt = save_checkpoint(model, tmp_path / "nan.pt")
    expect(ExportErrorCode.INVALID_PARAMETERS, lambda: export_native(make_request(checkpoint=ckpt), registry))


def test_s20_invalid_output_path(make_request: MakeRequest, registry: ArchitectureRegistry, tmp_path: Path) -> None:
    expect(ExportErrorCode.INVALID_OUTPUT_PATH, lambda: export_native(make_request(output_dir=tmp_path / "missing"), registry))
    a_file = tmp_path / "file.txt"
    a_file.write_text("x")
    expect(ExportErrorCode.INVALID_OUTPUT_PATH, lambda: export_native(make_request(output_dir=a_file), registry))


def test_s21_insufficient_disk_space(
    make_request: MakeRequest, registry: ArchitectureRegistry, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Simulated: disk_usage reports 1 KiB free."""
    monkeypatch.setattr(native_mod.shutil, "disk_usage", lambda p: type("U", (), {"free": 1024})())
    req = make_request()
    expect(ExportErrorCode.INSUFFICIENT_DISK_SPACE, lambda: export_native(req, registry))
    assert list(req.output_dir.iterdir()) == []


def test_s21_disk_full_while_writing(
    make_request: MakeRequest, registry: ArchitectureRegistry, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Simulated: the write fails with ENOSPC after part of the file was written."""

    def full(tensors, path, metadata=None):  # type: ignore[no-untyped-def]
        Path(path).write_bytes(b"partial")
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(native_mod, "save_file", full)
    req = make_request()
    expect(ExportErrorCode.INSUFFICIENT_DISK_SPACE, lambda: export_native(req, registry))
    assert list(req.output_dir.iterdir()) == []


def test_s22_permission_denied(
    make_request: MakeRequest, registry: ArchitectureRegistry, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Simulated: on Windows a read-only attribute does not stop writes into a folder, so the OS error is injected."""

    def denied(*a, **k):  # type: ignore[no-untyped-def]
        raise PermissionError(13, "Access is denied")

    monkeypatch.setattr(native_mod.tempfile, "mkdtemp", denied)
    expect(ExportErrorCode.PERMISSION_DENIED, lambda: export_native(make_request(), registry))
    monkeypatch.undo()
    monkeypatch.setattr(native_mod, "save_file", denied)
    req = make_request()
    expect(ExportErrorCode.PERMISSION_DENIED, lambda: export_native(req, registry))
    assert list(req.output_dir.iterdir()) == []


@pytest.mark.parametrize("exc", [KeyboardInterrupt, OSError])
def test_s23_interrupted_export(
    exc: type[BaseException], make_request: MakeRequest, registry: ArchitectureRegistry, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = native_mod.save_file

    def interrupted(tensors, path, metadata=None):  # type: ignore[no-untyped-def]
        real(tensors, path, metadata=metadata)
        with open(path, "r+b") as f:
            f.truncate(100)
        raise exc()

    monkeypatch.setattr(native_mod, "save_file", interrupted)
    req = make_request()
    if exc is KeyboardInterrupt:
        with pytest.raises(KeyboardInterrupt):
            export_native(req, registry)
    else:
        expect(ExportErrorCode.WRITE_FAILED, lambda: export_native(req, registry))
    assert list(req.output_dir.iterdir()) == []


def _rewrite_descriptor(artifact: Path, **changes: object) -> None:
    desc = json.loads((artifact / "native.json").read_text(encoding="utf-8"))
    desc.update(changes)
    (artifact / "native.json").write_text(json.dumps(desc), encoding="utf-8")


@pytest.mark.parametrize(
    ("changes", "code"),
    [
        ({"framework_version": "1.13.1"}, ExportErrorCode.INCOMPATIBLE_VERSION),
        ({"framework_version": "99.0.0"}, ExportErrorCode.INCOMPATIBLE_VERSION),
        ({"format_version": "2.0"}, ExportErrorCode.INCOMPATIBLE_VERSION),
        ({"format_version": "x"}, ExportErrorCode.ARTIFACT_CORRUPTED),
        ({"framework": "onnx"}, ExportErrorCode.UNSUPPORTED_FRAMEWORK),
        ({"format": "something-else"}, ExportErrorCode.UNSUPPORTED_FRAMEWORK),
    ],
)
def test_s24_incompatible_framework_version(
    changes: dict[str, object], code: ExportErrorCode, make_request: MakeRequest, registry: ArchitectureRegistry
) -> None:
    artifact = export_native(make_request(), registry).artifact_dir
    _rewrite_descriptor(artifact, **changes)
    expect(code, lambda: load_native(artifact, registry))


def test_s24_newer_minor_format_accepted(make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    artifact = export_native(make_request(), registry).artifact_dir
    _rewrite_descriptor(artifact, format_version="1.7")
    load_native(artifact, registry)


# ------------------------------------------------------------------ hardware (S31-S33)


def test_s31_cpu_export_and_reload(make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    result = export_native(make_request(device="cpu"), registry)
    assert result.report["environment"]["device"] == "cpu"
    native = load_native(result.artifact_dir, registry, device="cpu")
    assert all(p.device.type == "cpu" for p in native.model.parameters())


@pytest.mark.skipif(torch.cuda.is_available(), reason="checks the error path when no CUDA device exists")
def test_cuda_requested_without_cuda_is_an_error(make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    req = make_request(device="cuda")
    expect(ExportErrorCode.DEVICE_UNAVAILABLE, lambda: export_native(req, registry))
    assert list(req.output_dir.iterdir()) == []


@pytest.mark.skipif(not torch.cuda.is_available(), reason="NOT RUN: installed PyTorch has no CUDA support")
@pytest.mark.parametrize("task", TASKS)
def test_s32_gpu_export_and_reload(task: str, make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    result = export_native(make_request(task, device="cuda"), registry, ExportOptions())
    assert result.report["status"] == "passed"
    native = load_native(result.artifact_dir, registry, device="cuda")
    assert next(native.model.parameters()).device.type == "cuda"


@pytest.mark.skipif(not torch.cuda.is_available(), reason="NOT RUN: installed PyTorch has no CUDA support")
@pytest.mark.parametrize("task", TASKS)
def test_s33_gpu_exported_model_reloads_on_cpu(task: str, make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    result = export_native(make_request(task, device="cuda"), registry)
    cpu = load_native(result.artifact_dir, registry, device="cpu")
    x = make_reference_inputs(INPUT, 2, seed=3)
    gpu = load_native(result.artifact_dir, registry, device="cuda")
    a = infer(cpu.model, x)
    # cuDNN runs FP32 convolutions as TF32 by default (~1e-4 abs drift on the RTX 5050, see the test report).
    # Compare in full FP32 so the check is about the artifact, not about the GPU's math mode.
    tf32 = torch.backends.cudnn.allow_tf32
    torch.backends.cudnn.allow_tf32 = False
    try:
        b = {k: v.cpu() for k, v in infer(gpu.model, x.cuda()).items()}
    finally:
        torch.backends.cudnn.allow_tf32 = tf32
    failed = [c for c in compare_outputs(task, a, b, Tolerance(), 0.25) if not c["passed"]]
    assert failed == []


def test_classes_are_kept_in_descriptor(make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    artifact = export_native(make_request(), registry).artifact_dir
    desc = json.loads((artifact / "native.json").read_text(encoding="utf-8"))
    assert desc["classes"] == CLASSES and desc["input"]["normalize"]["mean"] == INPUT["normalize"]["mean"]
