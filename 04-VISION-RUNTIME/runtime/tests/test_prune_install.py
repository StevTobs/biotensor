"""BT-06.02.21 safe update: player/scripts/prune-install.py removes only what the old version shipped and the new one does not."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType

SCRIPT = Path(__file__).resolve().parents[2] / "player" / "scripts" / "prune-install.py"


def load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("prune_install", SCRIPT)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def make(root: Path, files: list[str]) -> None:
    for f in files:
        p = root / f
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text("x", encoding="utf-8")


def manifest(path: Path, files: list[str]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(files) + "\n", encoding="utf-8")
    return path


def test_removes_only_files_the_new_version_dropped(tmp_path: Path) -> None:
    prune = load()
    inst = tmp_path / "install"
    old_files = ["app.exe", "resources/app.asar"]
    old_files += ["resources/python/Lib/old_pkg/__init__.py", "resources/python/Lib/old_pkg-1.0.dist-info/METADATA"]
    new_files = ["app.exe", "resources/app.asar", "resources/python/Lib/new_pkg/__init__.py", "resources/install-files.txt"]
    make(inst, old_files + new_files + ["Uninstall app.exe", "resources/python/Lib/__pycache__/x.pyc"])
    manifest(inst / "resources" / "install-files.txt", new_files)
    old = manifest(tmp_path / "old.txt", old_files)
    removed = prune.prune(old, inst)
    assert sorted(removed) == sorted(old_files[2:])
    assert not (inst / "resources/python/Lib/old_pkg").exists()  # emptied folders go too
    for keep in new_files + ["Uninstall app.exe", "resources/python/Lib/__pycache__/x.pyc"]:
        assert (inst / keep).exists(), keep  # files outside the old manifest are never touched


def test_case_insensitive_names_are_kept(tmp_path: Path) -> None:
    prune = load()
    inst = tmp_path / "i"
    make(inst, ["Resources/App.asar"])
    manifest(inst / "resources" / "install-files.txt", ["resources/app.asar", "resources/install-files.txt"])
    assert prune.prune(manifest(tmp_path / "old.txt", ["Resources/App.asar"]), inst) == []
    assert (inst / "Resources/App.asar").exists()


def test_paths_outside_the_install_folder_are_ignored(tmp_path: Path) -> None:
    prune = load()
    inst = tmp_path / "i"
    outside = tmp_path / "keep.txt"
    outside.write_text("user file", encoding="utf-8")
    make(inst, ["a.txt"])
    manifest(inst / "resources" / "install-files.txt", ["a.txt", "resources/install-files.txt"])
    old = manifest(tmp_path / "old.txt", ["../keep.txt", str(outside), "C:/Windows/win.ini", "/etc/passwd", "a.txt"])
    assert prune.prune(old, inst) == []
    assert outside.exists()


def test_missing_manifests_keep_everything(tmp_path: Path) -> None:
    prune = load()
    inst = tmp_path / "i"
    make(inst, ["a.txt", "b.txt"])
    old = manifest(tmp_path / "old.txt", ["a.txt", "b.txt"])
    assert prune.prune(old, inst) == []  # new version without a manifest
    manifest(inst / "resources" / "install-files.txt", ["a.txt"])
    assert prune.prune(tmp_path / "missing.txt", inst) == []  # old version without a manifest
    assert (inst / "b.txt").exists()


def test_main_usage(tmp_path: Path, capsys) -> None:  # type: ignore[no-untyped-def]
    prune = load()
    assert prune.main([]) == 2
    assert prune.main([str(tmp_path / "none.txt"), str(tmp_path)]) == 0
    assert "removed 0 files" in capsys.readouterr().out
