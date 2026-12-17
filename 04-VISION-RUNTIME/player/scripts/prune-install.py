"""BT-06.02.21 Safe update, last step: remove files the previous version installed that this version no longer ships.

Run by the installer (scripts/installer.nsh, customInstall) with the bundled Python, after all new files are in place:

    python -I prune-install.py <old install-files.txt> <install folder>

Only paths listed in the OLD manifest and missing from the NEW one are removed, so files the program creates
later (caches, the uninstaller, anything outside the manifests) are never touched. Paths that are absolute or
leave the install folder are ignored. Any failure leaves extra files behind, never a broken program.
"""

from __future__ import annotations

import sys
from pathlib import Path

MANIFEST = "resources/install-files.txt"


def read_manifest(path: Path) -> set[str]:
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return set()
    out = set()
    for line in lines:
        rel = line.strip().replace("\\", "/")
        if not rel or rel.startswith("/") or ":" in rel or ".." in rel.split("/"):
            continue
        out.add(rel)
    return out


def prune(old_manifest: Path, install_dir: Path) -> list[str]:
    root = install_dir.resolve()
    old = read_manifest(old_manifest)
    new = read_manifest(root / MANIFEST)
    if not old or not new:
        return []  # nothing to compare: keep everything
    keep = {p.lower() for p in new}
    removed = []
    parents = set()
    for rel in sorted(old):
        if rel.lower() in keep:
            continue
        target = (root / rel).resolve()
        if root not in target.parents:
            continue
        try:
            if target.is_file() or target.is_symlink():
                target.unlink()
                removed.append(rel)
                parents.add(target.parent)
        except OSError:
            continue
    for d in sorted(parents, key=lambda p: len(p.parts), reverse=True):
        while d != root and root in d.parents:
            try:
                d.rmdir()  # only when empty
            except OSError:
                break
            d = d.parent
    return removed


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: prune-install.py <old install-files.txt> <install folder>", file=sys.stderr)
        return 2
    removed = prune(Path(argv[0]), Path(argv[1]))
    print(f"removed {len(removed)} files the previous version shipped")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
