"""B-17: after an app update the installed AI engine is the one shipped with the app (sample wheels; offline).

The fake `uv` really unpacks the wheel files into the venv's site-packages (like uv does), so the RECORD hash
checks run on real files. One test uses the real `uv` (when it is on this machine) with tiny wheels to prove the
update command itself works. No PyTorch, no network.
"""
from __future__ import annotations

import base64
import hashlib
import shutil
import subprocess
import sys
import threading
import time
import zipfile
from pathlib import Path
from typing import Any

import pytest

from bt_forge_host.ai_setup import (
    AI_SETUP_BUSY,
    AI_SETUP_FAILED,
    ENGINE_RECORD,
    AiSetupService,
    _run,
    installed_files_ok,
    venv_python,
)
from bt_forge_host.jobs import JobFailed, Jobs
from bt_forge_host.rpc import RpcError
from bt_forge_host.training import TRAINING_UNAVAILABLE, TrainingService

from .test_ai_setup import WEIGHT, wait


def make_wheel(folder: Path, name: str, version: str, files: dict[str, str]) -> Path:
    """A minimal valid wheel with a RECORD of SHA-256 hashes (what uv / pip write into dist-info)."""
    dist = f"{name}-{version}.dist-info"
    content = {**files, f"{dist}/METADATA": f"Metadata-Version: 2.1\nName: {name}\nVersion: {version}\n",
               f"{dist}/WHEEL": "Wheel-Version: 1.0\nGenerator: sample\nRoot-Is-Purelib: true\nTag: py3-none-any\n"}
    record = []
    for path, text in content.items():
        data = text.encode("utf-8")
        digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()
        record.append(f"{path},sha256={digest},{len(data)}")
    record.append(f"{dist}/RECORD,,")
    whl = folder / f"{name}-{version}-py3-none-any.whl"
    with zipfile.ZipFile(whl, "w") as z:
        for path, text in content.items():
            z.writestr(path, text)
        z.writestr(f"{dist}/RECORD", "\n".join(record) + "\n")
    return whl


def engine_wheels(folder: Path, build: str) -> None:
    """The engine wheels of one app build (same version string, different content: like real builds)."""
    for old in folder.glob("biotensor_*.whl"):
        old.unlink()
    make_wheel(folder, "biotensor_engine", "0.1.0.dev0", {
        "biotensor_engine/__init__.py": f"BUILD = {build!r}\n",
        "biotensor_engine/cli.py": f"# engine cli, build {build}\n",
        "biotensor_engine/train/metrics.py": f"# metrics of build {build}\n"})
    make_wheel(folder, "biotensor_package", "1.1.0", {"biotensor_package/__init__.py": f"# {build}\n"})


class Uv:
    """Fake uv: makes the venv, 'installs' locked packages (nothing) and unpacks wheels into site-packages."""

    def __init__(self, fail_engine_install: bool = False) -> None:
        self.calls: list[list[str]] = []
        self.fail_engine_install = fail_engine_install

    def __call__(self, cmd: list[str], job: Any, env: dict[str, str] | None = None) -> None:
        self.calls.append(list(cmd))
        if cmd[1:2] == ["venv"]:
            py = venv_python(Path(cmd[-1]))
            py.parent.mkdir(parents=True)
            py.write_bytes(b"")
            (Path(cmd[-1]) / "Lib" / "site-packages").mkdir(parents=True)
            (Path(cmd[-1]) / "pyvenv.cfg").write_text(f"home = {Path(sys.executable).parent}\n", encoding="utf-8")
            return
        wheels = [Path(a) for a in cmd if a.endswith(".whl")]
        if wheels:
            site = Path(cmd[cmd.index("--python") + 1]).parent.parent / "Lib" / "site-packages"
            for i, whl in enumerate(wheels):
                name = whl.name.split("-")[0]
                shutil.rmtree(site / name, ignore_errors=True)
                for d in site.glob(f"{name}-*.dist-info"):
                    shutil.rmtree(d)
                with zipfile.ZipFile(whl) as z:
                    z.extractall(site)
                if self.fail_engine_install and i == 0:  # power lost after the first wheel was unpacked
                    (site / "biotensor_package" / "__init__.py").write_text("half written", encoding="utf-8")
                    raise JobFailed(AI_SETUP_FAILED, "uv was interrupted", reason="engine")


def setup(tmp_path: Path, uv: Uv | None = None, jobs: Jobs | None = None):
    res = tmp_path / "res" / "ai"
    res.mkdir(parents=True, exist_ok=True)
    (tmp_path / "res" / "uv.exe").write_bytes(b"")
    for variant in ("cuda", "cpu"):
        (res / f"requirements-{variant}.txt").write_text(f"torch==2.14.0+{variant} \\\n    --hash=sha256:{'0' * 64}\n",
                                                         encoding="utf-8")
    manifest = res / "weights.json"
    manifest.write_text('{"weights": {}}', encoding="utf-8")
    if not list(res.glob("biotensor_engine-*.whl")):
        engine_wheels(res, "build-1")
    ready: list[tuple[Path, Path]] = []
    svc = AiSetupService(jobs or Jobs(), tmp_path / "home", tmp_path / "res" / "uv.exe", res, manifest,
                         tmp_path / "weights", on_ready=lambda p, d: ready.append((p, d)), runner=uv or Uv(),
                         fetcher=lambda *_a: None, base_python=Path(sys.executable), disk_free=lambda _p: 10**12,
                         has_gpu=lambda: False)
    return svc, ready


def site(tmp_path: Path) -> Path:
    return tmp_path / "home" / ".venv" / "Lib" / "site-packages"


def installed(tmp_path: Path) -> AiSetupService:
    svc, _ready = setup(tmp_path)
    assert wait(svc.jobs, svc.install({})["job_id"])["status"] == "completed"
    assert svc.engine_state(recheck=True) == "current"
    return svc


def restart(tmp_path: Path, uv: Uv | None = None) -> tuple[AiSetupService, list[tuple[Path, Path]]]:
    """The app starts again (a new host process): a new service over the same folders."""
    return setup(tmp_path, uv)


def test_fresh_install_records_the_engine_of_this_app(tmp_path: Path) -> None:
    installed(tmp_path)
    record = (tmp_path / "home" / ".venv" / ENGINE_RECORD).read_text(encoding="utf-8")
    assert "biotensor_engine-0.1.0.dev0-py3-none-any.whl" in record and "biotensor_package" in record
    assert "build-1" in (site(tmp_path) / "biotensor_engine" / "__init__.py").read_text(encoding="utf-8")


def test_app_update_replaces_only_the_engine_and_keeps_user_data(tmp_path: Path) -> None:
    installed(tmp_path)
    # user data that must survive: projects, licence, models, pretrained weights, PyTorch in the venv
    keep = {tmp_path / "data" / "projects" / "Sample" / "project.db": b"sample db",
            tmp_path / "data" / "license" / "license.dat": b"sample licence",
            tmp_path / "data" / "projects" / "Sample" / "models" / "m.safetensors": b"sample model",
            tmp_path / "weights" / "m-1234.pth": WEIGHT,
            site(tmp_path) / "torch" / "__init__.py": b"# sample torch"}
    for p, data in keep.items():
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)
    engine_wheels(tmp_path / "res" / "ai", "build-2")  # the installer of the new app version
    uv = Uv()
    svc, ready = restart(tmp_path, uv)
    assert svc.engine_state(recheck=True) == "outdated" and svc.engine_problem() == "outdated"
    job_id = svc.ensure_engine_current()
    assert job_id and wait(svc.jobs, job_id)["status"] == "completed"
    assert svc.engine_state(recheck=True) == "current" and svc.engine_problem() is None
    assert "build-2" in (site(tmp_path) / "biotensor_engine" / "__init__.py").read_text(encoding="utf-8")
    assert ready, "the training service is told to use (and probe) the updated engine"
    # offline, from the installer only; no new venv, no PyTorch step, nothing downloaded
    assert not any(c[1:2] == ["venv"] or "--require-hashes" in c for c in uv.calls)
    install = next(c for c in uv.calls if any(a.endswith(".whl") for a in c))
    assert {"--offline", "--no-index", "--no-deps", "--reinstall"} <= set(install)
    for p, data in keep.items():
        assert p.read_bytes() == data, p
    # the next start finds nothing to do
    svc2, _ = restart(tmp_path)
    assert svc2.ensure_engine_current() is None


def test_engine_installed_before_b17_has_no_record_and_is_updated(tmp_path: Path) -> None:
    installed(tmp_path)
    (tmp_path / "home" / ".venv" / ENGINE_RECORD).unlink()
    svc, _ = restart(tmp_path)
    assert svc.engine_state(recheck=True) == "outdated"
    assert wait(svc.jobs, svc.ensure_engine_current())["status"] == "completed"
    assert svc.engine_state(recheck=True) == "current"


@pytest.mark.parametrize("damage", ["changed", "missing_file", "missing_package"])
def test_damaged_engine_files_are_found_and_repaired(tmp_path: Path, damage: str) -> None:
    installed(tmp_path)
    s = site(tmp_path)
    if damage == "changed":
        (s / "biotensor_engine" / "train" / "metrics.py").write_text("# edited", encoding="utf-8")
    elif damage == "missing_file":
        (s / "biotensor_engine" / "cli.py").unlink()
    else:
        shutil.rmtree(s / "biotensor_engine")
    svc, _ = restart(tmp_path)
    assert svc.engine_state(recheck=True) == "damaged"
    assert wait(svc.jobs, svc.ensure_engine_current())["status"] == "completed"
    assert installed_files_ok(tmp_path / "home" / ".venv", ("biotensor_engine", "biotensor_package"))
    assert svc.engine_state(recheck=True) == "current"


def test_interrupted_update_is_reported_and_repaired_at_the_next_start(tmp_path: Path) -> None:
    installed(tmp_path)
    engine_wheels(tmp_path / "res" / "ai", "build-2")
    svc, _ = restart(tmp_path, Uv(fail_engine_install=True))
    info = wait(svc.jobs, svc.ensure_engine_current())
    assert info["status"] == "failed" and info["error"]["reason"] == "engine_update"
    assert not (tmp_path / "home" / ".venv" / ENGINE_RECORD).exists()  # never "current" by mistake
    assert svc.engine_state(recheck=True) == "failed" and svc.status({})["engine_error"]
    assert svc.engine_problem() == "failed"  # training waits: no half-updated engine is run
    svc2, _ = restart(tmp_path)  # power back, the app starts again
    assert svc2.engine_state(recheck=True) == "outdated"
    assert wait(svc2.jobs, svc2.ensure_engine_current())["status"] == "completed"
    assert svc2.engine_state(recheck=True) == "current"
    assert "build-2" in (site(tmp_path) / "biotensor_engine" / "__init__.py").read_text(encoding="utf-8")


def test_training_waits_for_the_engine_of_this_app(tmp_path: Path) -> None:
    installed(tmp_path)
    engine_wheels(tmp_path / "res" / "ai", "build-2")
    svc, _ = restart(tmp_path)
    py = venv_python(tmp_path / "home" / ".venv")
    training = TrainingService(None, Jobs(), py, tmp_path / "home", tmp_path / "weights")  # type: ignore[arg-type]
    training.engine_gate = svc.engine_problem
    assert training.options({}) == {"available": False, "reason": "engine_outdated"}
    with pytest.raises(JobFailed) as e:
        training._spawn("probe")
    assert e.value.payload["code"] == TRAINING_UNAVAILABLE and e.value.payload["reason"] == "engine_outdated"


def test_update_waits_for_running_engine_work(tmp_path: Path) -> None:
    installed(tmp_path)
    engine_wheels(tmp_path / "res" / "ai", "build-2")
    jobs = Jobs()
    svc, _ = setup(tmp_path, jobs=jobs)
    release = threading.Event()
    train = jobs.start("train", "", lambda j: release.wait(5) and None)
    try:
        with pytest.raises(RpcError) as e:
            svc.update_engine({})
        assert e.value.data["code"] == AI_SETUP_BUSY
        assert svc.ensure_engine_current() is None  # tried again at the next start / from the Home page
    finally:
        release.set()
        wait(jobs, train.id)
    assert wait(jobs, svc.update_engine({})["job_id"])["status"] == "completed"


def test_development_build_is_not_managed(tmp_path: Path) -> None:
    svc = AiSetupService(Jobs(), None, None, None, None, tmp_path, on_ready=lambda p, d: None)
    assert svc.engine_state() == "not_managed" and svc.engine_problem() is None
    assert svc.ensure_engine_current() is None


UV = shutil.which("uv")


@pytest.mark.skipif(UV is None, reason="needs the uv tool on this machine")
def test_real_uv_updates_the_engine_offline(tmp_path: Path) -> None:
    """The real uv with tiny sample wheels: the update command installs the new build over the old one."""
    jobs = Jobs()
    svc, _ = setup(tmp_path, jobs=jobs)
    svc.uv, svc.runner = Path(UV), _run  # type: ignore[arg-type]
    venv = tmp_path / "home" / ".venv"
    subprocess.run([UV, "venv", "--no-config", "--python", sys.executable, str(venv)], check=True,  # noqa: S603 (fixed test command)
                   capture_output=True)
    (venv / "bt-ready").write_text("cpu", encoding="utf-8")
    wheels = sorted((tmp_path / "res" / "ai").glob("biotensor_*.whl"))
    subprocess.run([UV, "pip", "install", "--no-config", "--python", str(venv_python(venv)), "--offline",  # noqa: S603 (fixed test command)
                    "--no-index", "--no-deps", *map(str, wheels)], check=True, capture_output=True)
    svc._write_record(venv, svc._wheel_hashes())
    assert svc.engine_state(recheck=True) == "current"
    engine_wheels(tmp_path / "res" / "ai", "build-2")
    assert svc.engine_state(recheck=True) == "outdated"
    t0 = time.monotonic()
    info = wait(jobs, svc.update_engine({})["job_id"])
    assert info["status"] == "completed", info
    assert svc.engine_state(recheck=True) == "current"
    out = subprocess.run([str(venv_python(venv)), "-I", "-c", "import biotensor_engine; print(biotensor_engine.BUILD)"],  # noqa: S603 (fixed test command)
                         check=True, capture_output=True, text=True).stdout.strip()
    assert out == "build-2"
    assert time.monotonic() - t0 < 60
