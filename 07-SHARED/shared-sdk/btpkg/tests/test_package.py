"""biotensor_package: write / open / sign / verify, and the attacks a package must not get through."""

from __future__ import annotations

import copy
import json
import zipfile
from pathlib import Path
from typing import Any

import pytest

from biotensor_package import (
    PackageError,
    PackageErrorCode,
    file_entry,
    generate_private_key,
    key_id,
    open_package,
    public_key_b64,
    sign,
    write_package,
)
from biotensor_package.manifest import canonical_bytes

SCHEMA = Path(__file__).resolve().parents[3] / "api-contracts" / "model-package.schema.json"
COPY = Path(__file__).resolve().parents[1] / "src" / "biotensor_package" / "model-package.schema.json"


def _manifest(model: Path, extra: Path | None = None) -> dict[str, Any]:
    m: dict[str, Any] = {
        "format": "btpkg",
        "format_version": "1.1",
        "package_id": "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a",
        "name": "test package (synthetic)",
        "version": "1.0.0",
        "task": "classification",
        "created_at": "2026-12-15T08:00:00Z",
        "created_by": {"app": "vision-forge", "app_version": "0.1.0", "edition": "professional"},
        "classes": [{"id": 0, "name": "good"}, {"id": 1, "name": "bad"}],
        "input": {
            "width": 32,
            "height": 32,
            "channels": 3,
            "color_order": "RGB",
            "layout": "NCHW",
            "resize": "stretch",
            "normalize": {"scale": 0.00392156862745098, "mean": [0.5, 0.5, 0.5], "std": [0.5, 0.5, 0.5]},
        },
        "output": {"decoder": "softmax"},
        "models": [{**file_entry("models/model.onnx", model), "format": "onnx", "precision": "fp32", "opset": 17}],
        "runtime": {"min_version": "0.1.0"},
    }
    if extra is not None:
        m["extras"] = [file_entry("examples/infer.py", extra)]
    return m


@pytest.fixture
def parts(tmp_path: Path) -> tuple[Path, Path]:
    model = tmp_path / "model.onnx"
    model.write_bytes(b"not really onnx, only bytes for the package tests" * 100)
    extra = tmp_path / "infer.py"
    extra.write_text("print('example')\n", encoding="utf-8")
    return model, extra


def _write(tmp_path: Path, parts: tuple[Path, Path], name: str = "p.btpkg", key: Any = None) -> Path:
    model, extra = parts
    m = _manifest(model, extra)
    if key is not None:
        m = sign(m, key)
    out = tmp_path / name
    write_package(m, {"models/model.onnx": model, "examples/infer.py": extra}, out)
    return out


def _rewrite(src: Path, dst: Path, edit: Any) -> Path:
    """Copy a package entry by entry, letting ``edit(name, data)`` change, drop (None) or add entries."""
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w") as zout:
        for info in zin.infolist():
            data = edit(info.filename, zin.read(info))
            if data is not None:
                zout.writestr(info.filename, data)
        for name, data in getattr(edit, "add", {}).items():
            zout.writestr(name, data)
    return dst


def test_schema_copy_matches_contract() -> None:
    assert COPY.read_bytes() == SCHEMA.read_bytes()


def test_round_trip_and_extract(tmp_path: Path, parts: tuple[Path, Path]) -> None:
    pkg = _write(tmp_path, parts)
    opened = open_package(pkg, extract_to=tmp_path / "x")
    assert opened.signature == "unsigned"
    assert opened.files["models/model.onnx"].read_bytes() == parts[0].read_bytes()
    assert opened.files["examples/infer.py"].read_bytes() == parts[1].read_bytes()


def test_never_overwrites(tmp_path: Path, parts: tuple[Path, Path]) -> None:
    pkg = _write(tmp_path, parts)
    before = pkg.read_bytes()
    with pytest.raises(PackageError):
        _write(tmp_path, parts)
    assert pkg.read_bytes() == before
    assert [p.name for p in tmp_path.iterdir() if p.name.endswith(".tmp")] == []


def test_listed_and_given_files_must_agree(tmp_path: Path, parts: tuple[Path, Path]) -> None:
    model, extra = parts
    with pytest.raises(PackageError):
        write_package(_manifest(model, extra), {"models/model.onnx": model}, tmp_path / "a.btpkg")
    m = _manifest(model)
    model.write_bytes(b"changed after listing")
    with pytest.raises(PackageError) as e:
        write_package(m, {"models/model.onnx": model}, tmp_path / "b.btpkg")
    assert e.value.code == PackageErrorCode.FILE_MISMATCH


def test_signature_trusted_untrusted_and_tampered(tmp_path: Path, parts: tuple[Path, Path]) -> None:
    key = generate_private_key()
    pkg = _write(tmp_path, parts, key=key)
    assert open_package(pkg).signature == "untrusted"
    trusted = {key_id(key): public_key_b64(key)}
    assert open_package(pkg, trusted_keys=trusted).signature == "trusted"
    assert open_package(pkg, trusted_keys=trusted, require_trusted_signature=True).signature == "trusted"
    with pytest.raises(PackageError) as e:
        open_package(pkg, require_trusted_signature=True)
    assert e.value.code == PackageErrorCode.SIGNATURE_INVALID

    def rename_class(name: str, data: bytes) -> bytes:
        if name != "manifest.json":
            return data
        m = json.loads(data)
        m["classes"][1]["name"] = "renamed"
        return json.dumps(m).encode()

    bad = _rewrite(pkg, tmp_path / "tampered.btpkg", rename_class)
    with pytest.raises(PackageError) as e:
        open_package(bad)
    assert e.value.code == PackageErrorCode.SIGNATURE_INVALID

    other = generate_private_key()

    def swap_key(name: str, data: bytes) -> bytes:  # re-signed by someone else: valid but not trusted
        return json.dumps(sign(json.loads(data), other)).encode() if name == "manifest.json" else data

    resigned = _rewrite(pkg, tmp_path / "resigned.btpkg", swap_key)
    assert open_package(resigned, trusted_keys=trusted).signature == "untrusted"
    with pytest.raises(PackageError):
        open_package(resigned, trusted_keys=trusted, require_trusted_signature=True)


def test_unsigned_package_refused_when_signature_required(tmp_path: Path, parts: tuple[Path, Path]) -> None:
    with pytest.raises(PackageError) as e:
        open_package(_write(tmp_path, parts), require_trusted_signature=True)
    assert e.value.code == PackageErrorCode.SIGNATURE_INVALID


def test_canonical_bytes_ignore_signature_and_key_order() -> None:
    a = {"b": 1, "a": [1, 2], "signature": {"x": 1}}
    b = {"a": [1, 2], "b": 1}
    assert canonical_bytes(a) == canonical_bytes(b) == b'{"a":[1,2],"b":1}'


def test_changed_model_bytes_are_detected(tmp_path: Path, parts: tuple[Path, Path]) -> None:
    pkg = _write(tmp_path, parts)

    def flip(name: str, data: bytes) -> bytes:
        return data[:-1] + bytes([data[-1] ^ 1]) if name == "models/model.onnx" else data

    bad = _rewrite(pkg, tmp_path / "flip.btpkg", flip)
    with pytest.raises(PackageError) as e:
        open_package(bad, extract_to=tmp_path / "x")
    assert e.value.code == PackageErrorCode.FILE_MISMATCH
    assert not (tmp_path / "x").exists()  # nothing half-extracted is left behind


@pytest.mark.parametrize(
    "name",
    ["../evil.py", "/abs/evil.py", "models/../../evil.py", "models\\evil.py", "C:/evil.py", "models/sub/evil.onnx", "evil.py"],
)
def test_unsafe_or_unlisted_paths_are_refused(tmp_path: Path, parts: tuple[Path, Path], name: str) -> None:
    pkg = _write(tmp_path, parts)

    def keep(n: str, data: bytes) -> bytes:
        return data

    keep.add = {name: b"payload"}  # type: ignore[attr-defined]
    bad = _rewrite(pkg, tmp_path / "bad.btpkg", keep)
    with pytest.raises(PackageError) as e:
        open_package(bad, extract_to=tmp_path / "x")
    assert e.value.code == PackageErrorCode.INVALID_PACKAGE
    assert not (tmp_path / "evil.py").exists()


def test_listed_unlisted_model_file_is_refused(tmp_path: Path, parts: tuple[Path, Path]) -> None:
    pkg = _write(tmp_path, parts)

    def keep(n: str, data: bytes) -> bytes:
        return data

    keep.add = {"models/extra.onnx": b"smuggled"}  # type: ignore[attr-defined]
    with pytest.raises(PackageError) as e:
        open_package(_rewrite(pkg, tmp_path / "bad.btpkg", keep))
    assert "does not list" in e.value.message


def test_missing_listed_file(tmp_path: Path, parts: tuple[Path, Path]) -> None:
    pkg = _write(tmp_path, parts)
    bad = _rewrite(pkg, tmp_path / "bad.btpkg", lambda n, d: None if n == "examples/infer.py" else d)
    with pytest.raises(PackageError) as e:
        open_package(bad)
    assert e.value.code == PackageErrorCode.FILE_MISMATCH


def test_symlink_entry_is_refused(tmp_path: Path, parts: tuple[Path, Path]) -> None:
    pkg = _write(tmp_path, parts)
    bad = tmp_path / "link.btpkg"
    with zipfile.ZipFile(pkg) as zin, zipfile.ZipFile(bad, "w") as zout:
        for info in zin.infolist():
            data = zin.read(info)
            if info.filename == "examples/infer.py":
                info.external_attr = 0o120777 << 16
            zout.writestr(info, data)
    with pytest.raises(PackageError, match="link"):
        open_package(bad)


def test_zip_bomb_is_refused(tmp_path: Path, parts: tuple[Path, Path]) -> None:
    model, extra = parts
    big = tmp_path / "zeros.onnx"
    big.write_bytes(b"\0" * (8 * 1024 * 1024))
    m = _manifest(big, extra)
    m["models"][0]["path"] = "models/model.onnx"
    bad = tmp_path / "bomb.btpkg"
    with zipfile.ZipFile(bad, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        z.writestr("manifest.json", json.dumps(m))
        z.write(big, "models/model.onnx")
        z.write(extra, "examples/infer.py")
    with pytest.raises(PackageError, match="expands"):
        open_package(bad)


def test_size_limit(tmp_path: Path, parts: tuple[Path, Path]) -> None:
    with pytest.raises(PackageError, match="larger"):
        open_package(_write(tmp_path, parts), max_total_bytes=100)


def test_not_a_zip_and_damaged(tmp_path: Path, parts: tuple[Path, Path]) -> None:
    f = tmp_path / "x.btpkg"
    f.write_bytes(b"PK\x03\x04 but not a zip")
    with pytest.raises(PackageError):
        open_package(f)
    pkg = _write(tmp_path, parts)
    data = pkg.read_bytes()
    cut = tmp_path / "cut.btpkg"
    cut.write_bytes(data[: len(data) // 2])
    with pytest.raises(PackageError):
        open_package(cut)


def _with_manifest(tmp_path: Path, parts: tuple[Path, Path], change: Any) -> Path:
    pkg = _write(tmp_path, parts)

    def edit(name: str, data: bytes) -> bytes:
        if name != "manifest.json":
            return data
        m = json.loads(data)
        change(m)
        return json.dumps(m).encode()

    return _rewrite(pkg, tmp_path / "edited.btpkg", edit)


def test_format_version_rules(tmp_path: Path, parts: tuple[Path, Path]) -> None:
    newer_minor = _with_manifest(tmp_path, parts, lambda m: m.update(format_version="1.9"))
    assert open_package(newer_minor).manifest["format_version"] == "1.9"
    for f in ("edited.btpkg", "p.btpkg"):
        (tmp_path / f).unlink()
    with pytest.raises(PackageError) as e:
        open_package(_with_manifest(tmp_path, parts, lambda m: m.update(format_version="2.0")))
    assert e.value.code == PackageErrorCode.UNSUPPORTED_FORMAT


def test_education_edition_is_its_own_edition(tmp_path: Path, parts: tuple[Path, Path]) -> None:
    """Format 1.2: Education is written as itself (not as Professional), with its licence term of no commercial use."""

    def edu(m: dict[str, Any]) -> None:
        m.update(format_version="1.2")
        m["created_by"].update(edition="education", commercial_use=False)

    opened = open_package(_with_manifest(tmp_path, parts, edu))
    assert opened.manifest["created_by"] == {
        "app": "vision-forge",
        "app_version": "0.1.0",
        "edition": "education",
        "commercial_use": False,
    }


def test_runtime_too_old(tmp_path: Path, parts: tuple[Path, Path]) -> None:
    pkg = _with_manifest(tmp_path, parts, lambda m: m["runtime"].update(min_version="9.0.0"))
    with pytest.raises(PackageError) as e:
        open_package(pkg, runtime_version="0.1.0")
    assert e.value.code == PackageErrorCode.RUNTIME_TOO_OLD


@pytest.mark.parametrize(
    "change",
    [
        lambda m: m["classes"].append({"id": 5, "name": "gap"}),
        lambda m: m["classes"].append({"id": 2, "name": "good"}),
        lambda m: m.update(task="pose"),
        lambda m: m["models"][0].update(path="../model.onnx"),
        lambda m: m.update(unknown_field=1),
        lambda m: m["created_by"].update(edition="ultimate"),
        lambda m: m["created_by"].update(edition="runtime-pro"),
    ],
)
def test_invalid_manifests(tmp_path: Path, parts: tuple[Path, Path], change: Any) -> None:
    with pytest.raises(PackageError) as e:
        open_package(_with_manifest(tmp_path, parts, change))
    assert e.value.code == PackageErrorCode.INVALID_PACKAGE


def test_manifest_copy_not_mutated(parts: tuple[Path, Path]) -> None:
    m = _manifest(*parts)
    before = copy.deepcopy(m)
    sign(m, generate_private_key())
    assert m == before
