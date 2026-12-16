"""Builds the AI Engine offline pack for machines without internet (BT-06.03.09).

Run on a machine WITH internet, from 03-VISION-FORGE/desktop:

    uv run --project ../host python scripts/make_ai_offline_pack.py --variant cuda --out release/offline
    uv run --project ../host python scripts/make_ai_offline_pack.py --variant cpu  --out release/offline

The result is a folder `BIOTENSOR-AI-Engine-Offline-<variant>-<platform>/` with

    offline-pack.json   format, PyTorch pins, platform and the SHA-256 of every file
    wheels/             PyTorch, torchvision and every package the AI engine needs (Windows, Python 3.12)
    weights/            the pinned pretrained weights (checked against weights.json while downloading)

Copy the whole folder to the offline machine (USB drive or file share) and pick it in Vision Forge:
Home → สถานะระบบ → AI Engine → "ติดตั้งจากชุดออฟไลน์". Only public packages and weights are in the pack:
no licence, customer data or keys.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

from bt_forge_host.ai_setup import (
    PACK_FORMAT,
    PACK_MANIFEST,
    PYPI,
    TORCH,
    TORCH_INDEX,
    WEIGHTS_HOST,
    _platform_tag,
)

HERE = Path(__file__).resolve().parent
ENGINE = HERE.parent.parent / "engine"
SHARED_PACKAGE = HERE.parent.parent.parent / "07-SHARED" / "shared-sdk" / "btpkg"
WEIGHTS_JSON = ENGINE / "biotensor_engine" / "models" / "weights.json"
PIP = "pip==25.3"
TARGET = ["--platform", "win_amd64", "--python-version", "3.12", "--only-binary=:all:"]


def engine_requirements() -> list[str]:
    """The engine's own runtime dependencies other than torch / torchvision (those come from the PyTorch index)."""
    import tomllib

    def deps(pyproject: Path) -> list[str]:
        return tomllib.loads(pyproject.read_text(encoding="utf-8"))["project"]["dependencies"]

    # biotensor-package (07-SHARED) is not on PyPI: its wheel ships next to the engine wheel, so only its own
    # dependencies go into the pack.
    names = deps(ENGINE / "pyproject.toml") + deps(SHARED_PACKAGE / "pyproject.toml")
    return [d.split("#")[0].strip() for d in names if not d.startswith(("torch", "torchvision", "biotensor-"))]


def download(args: list[str], dest: Path) -> None:
    cmd = ["uvx", "--from", PIP, "pip", "download", "--no-cache-dir", "--dest", str(dest), *TARGET, *args]
    print("+", " ".join(cmd), flush=True)
    subprocess.run(cmd, check=True)  # noqa: S603 (fixed tool, our arguments)


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--variant", choices=("cuda", "cpu"), required=True)
    ap.add_argument("--out", type=Path, required=True)
    a = ap.parse_args()
    if sys.version_info[:2] != (3, 12):
        print("run with Python 3.12 (the version bundled in the installer)", file=sys.stderr)
        return 2
    platform = _platform_tag()
    if not platform.startswith("windows-x64"):
        print(f"the pack is for Windows x64 and records the platform of this machine ({platform})", file=sys.stderr)
        return 2
    root = a.out.resolve() / f"BIOTENSOR-AI-Engine-Offline-{a.variant}-{platform}"
    if root.exists():
        print(f"{root} exists; remove it first", file=sys.stderr)
        return 2
    staging = root.with_name(root.name + ".partial")
    shutil.rmtree(staging, ignore_errors=True)
    wheels, weights = staging / "wheels", staging / "weights"
    wheels.mkdir(parents=True)
    weights.mkdir()

    download(["--index-url", TORCH_INDEX[a.variant], *TORCH], wheels)
    download(["--index-url", PYPI, *engine_requirements()], wheels)

    pinned = json.loads(WEIGHTS_JSON.read_text(encoding="utf-8"))["weights"]
    for entry in pinned.values():
        url, name = str(entry["url"]), Path(str(entry["file"])).name
        if not url.startswith(WEIGHTS_HOST):
            raise SystemExit(f"weights URL not on the pinned host: {url}")
        dest = weights / name
        print("+ weights", name, flush=True)
        req = urllib.request.Request(url, headers={"User-Agent": "BIOTENSOR-Vision-Forge-pack"})  # noqa: S310
        with urllib.request.urlopen(req, timeout=120) as res, dest.open("wb") as out:  # noqa: S310
            shutil.copyfileobj(res, out)
        if sha256(dest) != entry["sha256"]:
            raise SystemExit(f"weights checksum mismatch: {name}")

    if not any(p.name.startswith("torch-") for p in wheels.iterdir()):
        raise SystemExit("PyTorch was not downloaded")
    files = {f"{p.parent.name}/{p.name}": sha256(p) for d in (wheels, weights) for p in sorted(d.iterdir())}
    manifest = {"format": PACK_FORMAT, "version": 1, "variant": a.variant, "platform": platform,
                "torch": list(TORCH), "files": files}
    (staging / PACK_MANIFEST).write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    staging.rename(root)
    size = sum(p.stat().st_size for p in root.rglob("*") if p.is_file())
    print(f"offline pack: {root} ({len(files)} files, {size / 1024**2:.0f} MB)")
    print(f"SHA-256 of {PACK_MANIFEST}: {sha256(root / PACK_MANIFEST)}  (publish it next to the download)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
