"""DEV TOOL: download the pinned pretrained weights listed in biotensor_engine/models/weights.json.

    python devtools/fetch_weights.py --dest "%APPDATA%/BIOTENSOR Vision Forge/weights"

The installer will ship these files (BT-04.01.18); the app itself never downloads models. Each file is
accepted only if its size and SHA-256 match the pinned values. Nothing about the user or their data is sent.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import tempfile
import urllib.request
from pathlib import Path

CATALOG = Path(__file__).resolve().parents[1] / "biotensor_engine" / "models" / "weights.json"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dest", type=Path, required=True)
    args = parser.parse_args()
    weights = json.loads(CATALOG.read_text(encoding="utf-8"))["weights"]
    args.dest.mkdir(parents=True, exist_ok=True)
    failed = 0
    for name, info in weights.items():
        target = args.dest / info["file"]
        if target.is_file() and target.stat().st_size == info["bytes"]:
            print(f"{name}: already present")
            continue
        if not info["url"].startswith("https://download.pytorch.org/"):
            print(f"{name}: unexpected source, skipped")
            failed += 1
            continue
        fd, tmp = tempfile.mkstemp(dir=args.dest, suffix=".part")
        h = hashlib.sha256()
        size = 0
        with os.fdopen(fd, "wb") as out, urllib.request.urlopen(info["url"], timeout=60) as resp:  # noqa: S310 (pinned https URL)
            while chunk := resp.read(1024 * 1024):
                h.update(chunk)
                size += len(chunk)
                out.write(chunk)
        if size != info["bytes"] or h.hexdigest() != info["sha256"]:
            os.remove(tmp)
            print(f"{name}: SHA-256 or size mismatch, discarded")
            failed += 1
            continue
        os.replace(tmp, target)
        print(f"{name}: installed {info['file']}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
