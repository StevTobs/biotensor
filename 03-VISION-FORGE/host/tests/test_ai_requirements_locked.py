"""BT-06.02.33 F-3: the AI Engine package lists shipped in the installer are fully pinned, hashed and in step with
engine/uv.lock (desktop/scripts/lock_ai_requirements.py makes them; this test catches a stale or hand-edited list)."""
from __future__ import annotations

import re
import tomllib
from pathlib import Path

import pytest

from bt_forge_host.ai_setup import TORCH

FORGE = Path(__file__).resolve().parents[2]
LISTS = FORGE / "desktop" / "config" / "ai-requirements"
EXPECTED = {"windows-x64-cuda": "+cu130", "windows-x64-cpu": "+cpu", "macos-arm64-cpu": ""}
REQ = re.compile(r"^([a-z0-9][a-z0-9._-]*)==([^\s;\\]+)")


def parse(path: Path) -> dict[str, tuple[str, int]]:
    """name -> (version, number of hashes)."""
    out: dict[str, tuple[str, int]] = {}
    current = ""
    for line in path.read_text(encoding="utf-8").splitlines():
        if m := REQ.match(line):
            current = m.group(1).replace("_", "-")
            assert current not in out, f"{path.name}: {current} listed twice"
            out[current] = (m.group(2), 0)
        elif line.strip().startswith("--hash=sha256:"):
            assert current, f"{path.name}: hash before any package"
            assert re.fullmatch(r"--hash=sha256:[0-9a-f]{64}( \\)?", line.strip())
            version, n = out[current]
            out[current] = (version, n + 1)
        elif line.strip() and not line.lstrip().startswith("#"):
            raise AssertionError(f"{path.name}: unexpected line {line!r} (only name==version and hashes)")
    return out


def locked_versions() -> dict[str, set[str]]:
    data = tomllib.loads((FORGE / "engine" / "uv.lock").read_text(encoding="utf-8"))
    versions: dict[str, set[str]] = {}
    for pkg in data["package"]:
        if "version" in pkg:
            versions.setdefault(pkg["name"], set()).add(pkg["version"])
    return versions


def test_every_platform_list_is_present() -> None:
    assert sorted(p.stem for p in LISTS.glob("*.txt")) == sorted(EXPECTED)


@pytest.mark.parametrize("name", sorted(EXPECTED))
def test_list_is_pinned_hashed_and_matches_the_engine_lock(name: str) -> None:
    pkgs = parse(LISTS / f"{name}.txt")
    assert all(n > 0 for _v, n in pkgs.values()), "every package needs at least one hash"
    for pin in TORCH:  # the PyTorch-index builds the installer was tested with
        pkg, version = pin.split("==")
        assert pkgs[pkg][0] == version + EXPECTED[name]
    lock = locked_versions()
    for pkg, (version, _n) in pkgs.items():
        if pkg in ("torch", "torchvision"):
            continue
        assert version in lock.get(pkg, set()), f"{pkg}=={version} is not the version in engine/uv.lock"
    for needed in ("onnx", "onnxruntime", "pillow", "safetensors", "jsonschema", "cryptography", "numpy"):
        assert needed in pkgs
    assert not any(p.startswith("biotensor") for p in pkgs)  # those ship as wheels in the installer
