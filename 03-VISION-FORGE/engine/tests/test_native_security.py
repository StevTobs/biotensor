"""BT-05.01.01 security tests (S25-S30)."""

from __future__ import annotations

import hashlib
import json
import logging
import pathlib
import pickle
import zipfile
from collections.abc import Callable
from pathlib import Path

import pytest
import torch
from fixtures.architectures import train_synthetic
from test_native_export import expect, leftovers

from biotensor_engine.errors import ExportErrorCode
from biotensor_engine.export import ExportOptions, ExportRequest, export_native, load_native
from biotensor_engine.export import native as native_mod
from biotensor_engine.models import ArchitectureRegistry

MakeRequest = Callable[..., ExportRequest]


class Payload:
    """Pickling this creates a marker file when unpickled: proof that code ran."""

    def __init__(self, marker: Path) -> None:
        self.marker = marker

    def __reduce__(self):  # type: ignore[no-untyped-def]
        return (pathlib.Path.touch, (self.marker,))


def malicious_torch_checkpoint(path: Path, marker: Path) -> Path:
    torch.save({"model_state": train_synthetic("classification").state_dict(), "extra": Payload(marker)}, path)
    return path


# ------------------------------------------------------------------ S25 unsafe serialized object


def test_s25_malicious_torch_checkpoint_not_executed(
    make_request: MakeRequest, registry: ArchitectureRegistry, tmp_path: Path
) -> None:
    marker = tmp_path / "PWNED"
    ckpt = malicious_torch_checkpoint(tmp_path / "evil.pt", marker)
    assert zipfile.is_zipfile(ckpt)
    req = make_request(checkpoint=ckpt)
    expect(ExportErrorCode.UNSAFE_CONTENT, lambda: export_native(req, registry))
    assert not marker.exists()
    assert list(req.output_dir.iterdir()) == []


def test_s25_raw_pickle_checkpoint_refused(make_request: MakeRequest, registry: ArchitectureRegistry, tmp_path: Path) -> None:
    marker = tmp_path / "PWNED"
    ckpt = tmp_path / "evil.pth"
    ckpt.write_bytes(pickle.dumps({"model_state": {}, "x": Payload(marker)}))
    expect(ExportErrorCode.CHECKPOINT_UNREADABLE, lambda: export_native(make_request(checkpoint=ckpt), registry))
    assert not marker.exists()


def test_s25_pickle_disguised_as_safetensors_artifact(
    make_request: MakeRequest, registry: ArchitectureRegistry, tmp_path: Path
) -> None:
    """Even with a matching hash in native.json, a pickle in place of the weights is never unpickled."""
    artifact = export_native(make_request(), registry).artifact_dir
    marker = tmp_path / "PWNED"
    malicious_torch_checkpoint(artifact / "model.safetensors", marker)
    data = (artifact / "model.safetensors").read_bytes()
    desc = json.loads((artifact / "native.json").read_text(encoding="utf-8"))
    desc["weights"].update(sha256=hashlib.sha256(data).hexdigest(), bytes=len(data))
    (artifact / "native.json").write_text(json.dumps(desc), encoding="utf-8")
    expect(ExportErrorCode.ARTIFACT_CORRUPTED, lambda: load_native(artifact, registry))
    assert not marker.exists()


def test_s25_artifact_cannot_choose_code(make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    artifact = export_native(make_request(), registry).artifact_dir
    desc = json.loads((artifact / "native.json").read_text(encoding="utf-8"))
    desc["architecture"]["name"] = "os.system"
    (artifact / "native.json").write_text(json.dumps(desc), encoding="utf-8")
    expect(ExportErrorCode.UNSUPPORTED_ARCHITECTURE, lambda: load_native(artifact, registry))


def test_s25_tampered_weights_detected(make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    artifact = export_native(make_request(), registry).artifact_dir
    w = artifact / "model.safetensors"
    data = bytearray(w.read_bytes())
    data[-1] ^= 0x01
    w.write_bytes(bytes(data))
    expect(ExportErrorCode.ARTIFACT_CORRUPTED, lambda: load_native(artifact, registry))


# ------------------------------------------------------------------ S26 path traversal


@pytest.mark.parametrize(
    "name", ["../escape", "..\\escape", "a/b", "C:\\x", "/abs", "..", ".hidden", "CON", "nul.txt", "x" * 65, "trailing."]
)
def test_s26_path_traversal_in_name(name: str, make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    req = make_request(name=name)
    expect(ExportErrorCode.INVALID_OUTPUT_PATH, lambda: export_native(req, registry))
    assert list(req.output_dir.iterdir()) == []
    assert not (req.output_dir.parent / "escape").exists()


def test_s26_path_traversal_in_descriptor(make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    artifact = export_native(make_request(), registry).artifact_dir
    desc = json.loads((artifact / "native.json").read_text(encoding="utf-8"))
    desc["weights"]["file"] = "../../outside.safetensors"
    (artifact / "native.json").write_text(json.dumps(desc), encoding="utf-8")
    expect(ExportErrorCode.ARTIFACT_CORRUPTED, lambda: load_native(artifact, registry))


# ------------------------------------------------------------------ S27 unauthorized overwrite


def test_s27_existing_folder_is_never_overwritten(make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    req = make_request()
    victim = req.output_dir / req.name
    victim.mkdir()
    (victim / "keep.txt").write_text("customer data")
    expect(ExportErrorCode.OUTPUT_EXISTS, lambda: export_native(req, registry))
    assert (victim / "keep.txt").read_text() == "customer data" and len(list(victim.iterdir())) == 1


def test_s27_folder_created_during_export_is_not_replaced(
    make_request: MakeRequest, registry: ArchitectureRegistry, monkeypatch: pytest.MonkeyPatch
) -> None:
    req = make_request()
    victim = req.output_dir / req.name
    real = native_mod.load_native

    def racing(*a, **k):  # type: ignore[no-untyped-def]
        victim.mkdir()
        (victim / "other.txt").write_text("someone else")
        return real(*a, **k)

    monkeypatch.setattr(native_mod, "load_native", racing)
    expect(ExportErrorCode.OUTPUT_EXISTS, lambda: export_native(req, registry))
    assert (victim / "other.txt").read_text() == "someone else" and len(list(victim.iterdir())) == 1
    assert leftovers(req.output_dir) == []


# ------------------------------------------------------------------ S28 oversized


def test_s28_oversized_checkpoint(make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    req = make_request()
    expect(ExportErrorCode.FILE_TOO_LARGE, lambda: export_native(req, registry, ExportOptions(max_checkpoint_bytes=1024)))
    expect(ExportErrorCode.FILE_TOO_LARGE, lambda: export_native(req, registry, ExportOptions(max_artifact_bytes=1024)))
    assert list(req.output_dir.iterdir()) == []


def test_s28_oversized_artifact_on_load(make_request: MakeRequest, registry: ArchitectureRegistry) -> None:
    artifact = export_native(make_request(), registry).artifact_dir
    expect(ExportErrorCode.FILE_TOO_LARGE, lambda: load_native(artifact, registry, max_bytes=1024))
    (artifact / "native.json").write_text(" " * (1024 * 1024 + 1) + "{}", encoding="utf-8")
    expect(ExportErrorCode.FILE_TOO_LARGE, lambda: load_native(artifact, registry))


def test_s28_oversized_safetensors_header(make_request: MakeRequest, registry: ArchitectureRegistry, tmp_path: Path) -> None:
    bad = tmp_path / "huge-header.safetensors"
    bad.write_bytes((2**40).to_bytes(8, "little") + b"{}")
    expect(ExportErrorCode.CHECKPOINT_UNREADABLE, lambda: export_native(make_request(checkpoint=bad), registry))


# ------------------------------------------------------------------ S29 temporary files


def test_s29_no_temporary_files_after_any_outcome(
    make_request: MakeRequest, registry: ArchitectureRegistry, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    req = make_request()
    export_native(req, registry)
    monkeypatch.setattr(
        native_mod,
        "load_native",
        lambda *a, **k: (_ for _ in ()).throw(native_mod.EngineError(ExportErrorCode.ARTIFACT_CORRUPTED, "x")),
    )
    expect(ExportErrorCode.RELOAD_FAILED, lambda: export_native(make_request(name="second"), registry))
    assert sorted(p.name for p in req.output_dir.iterdir()) == [req.name]


# ------------------------------------------------------------------ S30 sensitive data in errors and logs


def test_s30_no_paths_in_errors_logs_or_artifacts(
    make_request: MakeRequest, registry: ArchitectureRegistry, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    secret_dir = tmp_path / "SECRET_customer_ACME"
    secret_dir.mkdir()
    caplog.set_level(logging.DEBUG, logger="biotensor_engine")
    messages = []
    for kwargs in (
        {"checkpoint": secret_dir / "missing.pt"},
        {"output_dir": secret_dir / "missing"},
        {"output_dir": secret_dir, "architecture": "nope"},
    ):
        try:
            export_native(make_request(**kwargs), registry)
        except native_mod.EngineError as e:
            messages.append(str(e))
    ok = export_native(make_request(output_dir=secret_dir), registry)
    texts = [*messages, caplog.text, *(p.read_text(encoding="utf-8") for p in ok.artifact_dir.glob("*.json"))]
    assert len(messages) == 3
    for text in texts:
        assert "SECRET_customer_ACME" not in text and str(tmp_path) not in text
