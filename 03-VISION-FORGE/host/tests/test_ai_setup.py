"""BT-06.03.03 / 04: installing the AI engine on demand (fake uv and downloads; nothing leaves the machine)."""
from __future__ import annotations

import hashlib
import json
import sys
import time
from pathlib import Path
from typing import Any

import pytest

from bt_forge_host.ai_setup import (
    AI_SETUP_BUSY,
    AI_SETUP_FAILED,
    AI_SETUP_NO_SPACE,
    AI_SETUP_UNAVAILABLE,
    TORCH_INDEX,
    AiSetupService,
    follow_base_python,
    venv_python,
)
from bt_forge_host.jobs import JobFailed, Jobs
from bt_forge_host.rpc import RpcError

WEIGHT = b"pretend weights (sample data)"


def wait(jobs: Jobs, job_id: str) -> dict[str, Any]:
    end = time.time() + 10
    while time.time() < end:
        info = jobs.get({"id": job_id})
        if info["status"] != "running":
            return info
        time.sleep(0.01)
    raise AssertionError("job did not finish")


class Fake:
    def __init__(self, tmp: Path, fail_at: str | None = None, sha: str | None = None) -> None:
        self.tmp = tmp
        self.calls: list[list[str]] = []
        self.fail_at = fail_at
        self.ready: list[tuple[Path, Path]] = []
        (tmp / "res" / "ai").mkdir(parents=True)
        (tmp / "res" / "uv.exe").write_bytes(b"")
        (tmp / "res" / "ai" / "biotensor_engine-0.1.0-py3-none-any.whl").write_bytes(b"")
        (tmp / "res" / "ai" / "biotensor_package-1.1.0-py3-none-any.whl").write_bytes(b"")
        for variant in ("cuda", "cpu"):  # the locked package lists (sample content)
            (tmp / "res" / "ai" / f"requirements-{variant}.txt").write_text(
                f"torch==2.14.0+{variant} \\\n    --hash=sha256:{'0' * 64}\n", encoding="utf-8")
        self.manifest = tmp / "res" / "ai" / "weights.json"
        self.manifest.write_text(json.dumps({"weights": {"m": {
            "file": "m-1234.pth", "url": "https://download.pytorch.org/models/m-1234.pth", "bytes": len(WEIGHT),
            "sha256": sha or hashlib.sha256(WEIGHT).hexdigest()}}}), encoding="utf-8")
        self.fetched: list[str] = []

    def runner(self, cmd: list[str], job: Any, env: dict[str, str] | None = None) -> None:
        self.calls.append(list(cmd))
        assert env and env["UV_CACHE_DIR"].endswith(".cache")
        if "--require-hashes" in cmd:  # pretend download into uv's cache
            Path(env["UV_CACHE_DIR"]).mkdir(parents=True, exist_ok=True)
            (Path(env["UV_CACHE_DIR"]) / "torch.whl").write_bytes(b"x" * 10)
        step = job.detail.get("step")
        if step == self.fail_at:
            raise JobFailed(AI_SETUP_FAILED, "boom", reason="network")
        if cmd[1:2] == ["venv"]:
            py = venv_python(Path(cmd[-1]))
            py.parent.mkdir(parents=True)
            py.write_bytes(b"")

    def fetcher(self, url: str, dest: Path, progress: Any) -> None:
        self.fetched.append(url)
        dest.write_bytes(WEIGHT)
        progress(len(WEIGHT))

    def service(self, jobs: Jobs, free: int = 100 * 1024**3, gpu: bool = True) -> AiSetupService:
        res = self.tmp / "res"
        return AiSetupService(jobs, self.tmp / "home", res / "uv.exe", res / "ai", self.manifest,
                              self.tmp / "weights", on_ready=lambda p, d: self.ready.append((p, d)),
                              runner=self.runner, fetcher=self.fetcher, base_python=Path(sys.executable),
                              disk_free=lambda _p: free, has_gpu=lambda: gpu)


def test_install_builds_engine_then_switches_in(tmp_path: Path) -> None:
    fake, jobs = Fake(tmp_path), Jobs()
    svc = fake.service(jobs)
    assert svc.status({}) == {"can_install": True, "installed": False, "installing": False, "gpu": True,
                              "engine": "not_installed", "engine_error": None}  # B-17 engine state
    started = svc.install({})
    assert started["variant"] == "cuda"
    info = wait(jobs, started["job_id"])
    assert info["status"] == "completed", info
    venv = tmp_path / "home" / ".venv"
    assert (venv / "bt-ready").read_text() == "cuda"
    assert not (tmp_path / "home" / ".venv-new").exists()
    assert svc.status({})["installed"] is True
    assert fake.ready == [(venv_python(venv), tmp_path / "home")]
    # BT-06.02.33 F-3: everything from the locked list in the installer, each file checked against its hash
    torch_cmd = next(c for c in fake.calls if "--require-hashes" in c)
    assert torch_cmd[torch_cmd.index("-r") + 1] == str(tmp_path / "res" / "ai" / "requirements-cuda.txt")
    assert TORCH_INDEX["cuda"] in torch_cmd
    assert not any(a.startswith(("torch", "onnx", "pillow")) for a in torch_cmd)  # nothing unpinned by name
    verify = next(c for c in fake.calls if c[1:3] == ["-I", "-c"])
    assert "torch.version.cuda" in verify[-1]
    engine_cmd = next(c for c in fake.calls if c[-1].endswith(".whl"))
    assert engine_cmd[-1].endswith("biotensor_engine-0.1.0-py3-none-any.whl")
    assert engine_cmd[-2].endswith("biotensor_package-1.1.0-py3-none-any.whl")  # shared library, not on PyPI
    # the bundled wheels resolve nothing more from the internet; pip check confirms nothing is missing
    assert {"--no-deps", "--offline", "--no-index"} <= set(engine_cmd) and "--index-url" not in engine_cmd
    assert fake.calls.index(engine_cmd) < next(i for i, c in enumerate(fake.calls) if c[1:3] == ["pip", "check"])
    assert (tmp_path / "weights" / "m-1234.pth").read_bytes() == WEIGHT
    assert not (tmp_path / "home" / ".cache").exists()  # download cache freed after success


def test_cpu_when_no_nvidia_driver(tmp_path: Path) -> None:
    fake, jobs = Fake(tmp_path), Jobs()
    started = fake.service(jobs, gpu=False).install({})
    assert started["variant"] == "cpu"
    wait(jobs, started["job_id"])
    torch_cmd = next(c for c in fake.calls if "--require-hashes" in c)
    assert TORCH_INDEX["cpu"] in torch_cmd and torch_cmd[-1].endswith("requirements-cpu.txt")


def test_no_locked_package_list_is_refused_before_starting(tmp_path: Path) -> None:
    fake, jobs = Fake(tmp_path), Jobs()
    (tmp_path / "res" / "ai" / "requirements-cuda.txt").unlink()
    with pytest.raises(RpcError) as err:
        fake.service(jobs).install({})
    assert err.value.data["code"] == AI_SETUP_UNAVAILABLE
    assert fake.calls == []


def test_existing_good_weights_are_not_downloaded_again(tmp_path: Path) -> None:
    fake, jobs = Fake(tmp_path), Jobs()
    (tmp_path / "weights").mkdir()
    (tmp_path / "weights" / "m-1234.pth").write_bytes(WEIGHT)
    wait(jobs, fake.service(jobs).install({})["job_id"])
    assert fake.fetched == []


@pytest.mark.parametrize("step", ["venv", "torch", "engine", "verify"])
def test_a_failed_step_leaves_nothing_half_installed(tmp_path: Path, step: str) -> None:
    fake, jobs = Fake(tmp_path, fail_at=step), Jobs()
    svc = fake.service(jobs)
    info = wait(jobs, svc.install({})["job_id"])
    assert info["status"] == "failed" and info["error"]["code"] == AI_SETUP_FAILED
    assert not (tmp_path / "home" / ".venv").exists()
    assert not (tmp_path / "home" / ".venv-new").exists()
    assert svc.status({})["installed"] is False and fake.ready == []


def test_tampered_weights_are_refused(tmp_path: Path) -> None:
    fake, jobs = Fake(tmp_path, sha="0" * 64), Jobs()
    info = wait(jobs, fake.service(jobs).install({})["job_id"])
    assert info["error"]["reason"] == "weights"
    assert not list((tmp_path / "weights").glob("*"))
    assert not (tmp_path / "home" / ".venv").exists()


def test_weights_only_from_the_pinned_host(tmp_path: Path) -> None:
    from bt_forge_host.ai_setup import _fetch

    with pytest.raises(JobFailed):
        _fetch("https://example.com/m.pth", tmp_path / "x", lambda n: None)


def test_reinstall_replaces_the_previous_engine(tmp_path: Path) -> None:
    fake, jobs = Fake(tmp_path), Jobs()
    svc = fake.service(jobs)
    wait(jobs, svc.install({})["job_id"])
    wait(jobs, svc.install({"variant": "cpu"})["job_id"])
    assert (tmp_path / "home" / ".venv" / "bt-ready").read_text() == "cpu"
    assert not (tmp_path / "home" / ".venv-old").exists()


def test_not_enough_space_is_refused_before_starting(tmp_path: Path) -> None:
    fake, jobs = Fake(tmp_path), Jobs()
    with pytest.raises(RpcError) as err:
        fake.service(jobs, free=1024).install({})
    assert err.value.data["code"] == AI_SETUP_NO_SPACE
    assert fake.calls == []


def test_development_build_cannot_install(tmp_path: Path) -> None:
    svc = AiSetupService(Jobs(), None, None, None, None, tmp_path, on_ready=lambda p, d: None)
    assert svc.status({})["can_install"] is False
    with pytest.raises(RpcError) as err:
        svc.install({})
    assert err.value.data["code"] == AI_SETUP_UNAVAILABLE


def test_one_install_at_a_time_and_bad_params(tmp_path: Path) -> None:
    fake, jobs = Fake(tmp_path), Jobs()
    import threading

    gate = threading.Event()
    jobs.start("train", "p", lambda j: gate.wait(5))
    svc = fake.service(jobs)
    with pytest.raises(RpcError) as err:
        svc.install({})
    assert err.value.data["code"] == AI_SETUP_BUSY
    gate.set()
    for bad in ({"variant": "rocm"}, {"path": "C:/x"}):
        with pytest.raises(RpcError):
            svc.install(bad)


def test_failed_install_keeps_download_cache_for_retry(tmp_path: Path) -> None:
    fake, jobs = Fake(tmp_path, fail_at="engine"), Jobs()
    wait(jobs, fake.service(jobs).install({})["job_id"])
    assert (tmp_path / "home" / ".cache" / "torch.whl").is_file()


def test_watch_moves_progress_with_downloaded_bytes(tmp_path: Path) -> None:
    import bt_forge_host.ai_setup as mod
    from bt_forge_host.jobs import Job

    job = Job("ai_install", "")
    job.detail = {"step": "torch"}
    cache = tmp_path / "c"
    cache.mkdir()
    old = mod.WATCH_SECONDS
    mod.WATCH_SECONDS = 0.01
    try:
        with mod._Watch(job, cache, expected=100, start=0.05, end=0.75):
            (cache / "a").write_bytes(b"x" * 50)
            end = time.time() + 2
            while job.progress < 0.3 and time.time() < end:
                time.sleep(0.01)
    finally:
        mod.WATCH_SECONDS = old
    assert job.progress == pytest.approx(0.05 + 0.7 * 0.5)
    assert job.detail == {"step": "torch", "downloaded_bytes": 50}


# ---------------------------------------------------------------- BT-06.03.09 offline pack


def make_pack(tmp: Path, variant: str = "cpu", **override: Any) -> Path:
    from bt_forge_host.ai_setup import PACK_FORMAT, PACK_MANIFEST, TORCH, _platform_tag

    root = tmp / "pack (ตัวอย่าง)"
    (root / "wheels").mkdir(parents=True)
    (root / "weights").mkdir()
    (root / "wheels" / "torch-2.14.0-cp312-cp312-win_amd64.whl").write_bytes(b"sample torch")
    (root / "wheels" / "pillow-13.0.0-cp312-cp312-win_amd64.whl").write_bytes(b"sample pillow")
    (root / "weights" / "m-1234.pth").write_bytes(WEIGHT)
    files = {f"{p.parent.name}/{p.name}": hashlib.sha256(p.read_bytes()).hexdigest()
             for d in ("wheels", "weights") for p in (root / d).iterdir()}
    manifest = {"format": PACK_FORMAT, "version": 1, "variant": variant, "platform": _platform_tag(),
                "torch": list(TORCH), "files": files, **override}
    (root / PACK_MANIFEST).write_text(json.dumps(manifest), encoding="utf-8")
    return root


def test_offline_pack_installs_without_network(tmp_path: Path) -> None:
    fake, jobs = Fake(tmp_path), Jobs()
    pack = make_pack(tmp_path)
    svc = fake.service(jobs, gpu=True)
    started = svc.install({"offline_pack": str(pack)})
    assert started["variant"] == "cpu" and started["offline"] is True  # the pack decides the variant
    info = wait(jobs, started["job_id"])
    assert info["status"] == "completed", info
    pip_calls = [c for c in fake.calls if c[1:3] == ["pip", "install"]]
    assert len(pip_calls) == 2
    for c in pip_calls:
        assert "--offline" in c and "--no-index" in c
        assert "--index-url" not in c
    # the pack's wheels must match the hashes in the installer's list, not the pack's own manifest
    assert pip_calls[0][pip_calls[0].index("--find-links") + 1] == str(pack / "wheels")
    assert "--require-hashes" in pip_calls[0] and pip_calls[0][-1].endswith("requirements-cpu.txt")
    assert fake.fetched == []  # weights came from the pack
    assert (tmp_path / "weights" / "m-1234.pth").read_bytes() == WEIGHT
    assert fake.ready


@pytest.mark.parametrize("change", ["missing", "damaged", "extra"])
def test_offline_pack_damaged_is_refused_and_leaves_nothing(tmp_path: Path, change: str) -> None:
    from bt_forge_host.ai_setup import AI_SETUP_BAD_PACK

    fake, jobs = Fake(tmp_path), Jobs()
    pack = make_pack(tmp_path)
    whl = pack / "wheels" / "pillow-13.0.0-cp312-cp312-win_amd64.whl"
    if change == "missing":
        whl.unlink()
    elif change == "damaged":
        whl.write_bytes(b"changed")
    else:
        (pack / "wheels" / "evil-1.0-py3-none-any.whl").write_bytes(b"x")
    info = wait(jobs, fake.service(jobs).install({"offline_pack": str(pack)})["job_id"])
    assert info["status"] == "failed"
    assert info["error"]["code"] == AI_SETUP_BAD_PACK
    assert not any(c[1:3] == ["pip", "install"] for c in fake.calls)
    assert not (tmp_path / "home" / ".venv").exists()
    assert not (tmp_path / "home" / ".venv-new").exists()


def test_offline_pack_weight_still_checked_against_installer_pin(tmp_path: Path) -> None:
    fake, jobs = Fake(tmp_path, sha="0" * 64), Jobs()  # installer pins another hash than the pack's file
    pack = make_pack(tmp_path)
    info = wait(jobs, fake.service(jobs).install({"offline_pack": str(pack)})["job_id"])
    assert info["status"] == "failed"
    assert info["error"]["reason"] == "weights"
    assert not (tmp_path / "home" / ".venv").exists()


@pytest.mark.parametrize(("override", "rel"), [
    ({"format": "something-else"}, None),
    ({"version": 2}, None),
    ({"variant": "rocm"}, None),
    ({"torch": ["torch==2.0.0", "torchvision==0.15.0"]}, None),
    ({"platform": "linux-arm64-cp311"}, None),
    ({"files": {}}, None),
    ({"files": {"wheels/../../evil.whl": "0" * 64}}, None),
    ({"files": {"other/x.whl": "0" * 64}}, None),
    ({"files": {"wheels/torch-2.14.0.whl": "NOTHEX"}}, None),
    ({"files": {"weights/m.pth": "0" * 64}}, None),  # no PyTorch in it
    ({}, "not-a-folder"),
    ({}, "relative"),
])
def test_offline_pack_manifest_is_checked_before_starting(tmp_path: Path, override: dict[str, Any],
                                                          rel: str | None) -> None:
    from bt_forge_host.ai_setup import AI_SETUP_BAD_PACK

    fake, jobs = Fake(tmp_path), Jobs()
    pack = make_pack(tmp_path, **override)
    arg = str(pack)
    if rel == "not-a-folder":
        arg = str(pack / "offline-pack.json")
    elif rel == "relative":
        arg = "pack"
    with pytest.raises(RpcError) as e:
        fake.service(jobs).install({"offline_pack": arg})
    assert e.value.data["code"] == AI_SETUP_BAD_PACK
    assert fake.calls == []


@pytest.mark.parametrize("value", [123, "", "x" * 2000])
def test_offline_pack_param_is_validated(tmp_path: Path, value: Any) -> None:
    fake, jobs = Fake(tmp_path), Jobs()
    with pytest.raises(RpcError) as e:
        fake.service(jobs).install({"offline_pack": value})
    assert e.value.data is None or "code" not in (e.value.data or {})


def _venv_cfg(venv: Path, home: str, version: str) -> Path:
    venv.mkdir(parents=True, exist_ok=True)
    cfg = venv / "pyvenv.cfg"
    cfg.write_text(f"home = {home}\nimplementation = CPython\nversion_info = {version}\n"
                   "include-system-site-packages = false\n", encoding="utf-8")
    return cfg


def test_engine_follows_the_app_to_a_new_install_folder(tmp_path: Path) -> None:
    """Installed per-user, then the new version for all users: the old Python folder is gone."""
    here = f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}"
    cfg = _venv_cfg(tmp_path / ".venv", r"C:\Users\x\AppData\Local\Programs\Forge\resources\python", here)
    base = tmp_path / "Program Files" / "Forge" / "resources" / "python" / "python.exe"
    assert follow_base_python(tmp_path / ".venv", base)
    text = cfg.read_text(encoding="utf-8")
    assert f"home = {base.parent}\n" in text and f"version_info = {here}" in text
    assert follow_base_python(tmp_path / ".venv", base)  # already right: nothing to do


def test_engine_built_for_another_python_needs_a_reinstall(tmp_path: Path) -> None:
    cfg = _venv_cfg(tmp_path / ".venv", r"C:\old\python", "3.9.1")
    assert not follow_base_python(tmp_path / ".venv", tmp_path / "python" / "python.exe")
    assert r"home = C:\old\python" in cfg.read_text(encoding="utf-8")  # left as it was
    assert not follow_base_python(tmp_path / "missing", tmp_path / "python" / "python.exe")
