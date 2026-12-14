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
        self.manifest = tmp / "res" / "ai" / "weights.json"
        self.manifest.write_text(json.dumps({"weights": {"m": {
            "file": "m-1234.pth", "url": "https://download.pytorch.org/models/m-1234.pth", "bytes": len(WEIGHT),
            "sha256": sha or hashlib.sha256(WEIGHT).hexdigest()}}}), encoding="utf-8")
        self.fetched: list[str] = []

    def runner(self, cmd: list[str], job: Any) -> None:
        self.calls.append(list(cmd))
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
    assert svc.status({}) == {"can_install": True, "installed": False, "installing": False, "gpu": True}
    started = svc.install({})
    assert started["variant"] == "cuda"
    info = wait(jobs, started["job_id"])
    assert info["status"] == "completed", info
    venv = tmp_path / "home" / ".venv"
    assert (venv / "bt-ready").read_text() == "cuda"
    assert not (tmp_path / "home" / ".venv-new").exists()
    assert svc.status({})["installed"] is True
    assert fake.ready == [(venv_python(venv), tmp_path / "home")]
    torch_cmd = next(c for c in fake.calls if "torch==2.14.0" in c)
    assert TORCH_INDEX["cuda"] in torch_cmd
    assert any(c[-1].endswith(".whl") for c in fake.calls)
    assert (tmp_path / "weights" / "m-1234.pth").read_bytes() == WEIGHT


def test_cpu_when_no_nvidia_driver(tmp_path: Path) -> None:
    fake, jobs = Fake(tmp_path), Jobs()
    started = fake.service(jobs, gpu=False).install({})
    assert started["variant"] == "cpu"
    wait(jobs, started["job_id"])
    assert TORCH_INDEX["cpu"] in next(c for c in fake.calls if "torch==2.14.0" in c)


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
