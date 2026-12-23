"""B-14: missing or damaged pretrained weights are found and put back only when the user asks, from the installer's
pins (file, host, SHA-256). Downloads are faked: nothing leaves the machine in these tests."""
from __future__ import annotations

import hashlib
import json
import threading
import time
from pathlib import Path
from typing import Any

import pytest

from bt_forge_host.ai_setup import (
    AI_SETUP_BUSY,
    AI_SETUP_FAILED,
    AI_SETUP_NO_SPACE,
    AI_SETUP_UNAVAILABLE,
    AiSetupService,
)
from bt_forge_host.jobs import JobFailed, Jobs
from bt_forge_host.rpc import RpcError

GOOD = b"pretend pretrained weights (sample data)"


def wait(jobs: Jobs, job_id: str, timeout: float = 10) -> dict[str, Any]:
    end = time.time() + timeout
    while time.time() < end:
        info = jobs.get({"id": job_id})
        if info["status"] != "running":
            return info
        time.sleep(0.01)
    raise AssertionError("job did not finish")


class Setup:
    def __init__(self, tmp: Path, sha: str | None = None, name: str = "m-1234.pth") -> None:
        self.weights = tmp / "weights"
        self.manifest = tmp / "weights.json"
        self.manifest.write_text(json.dumps({"weights": {"mobilenet": {
            "file": name, "url": "https://download.pytorch.org/models/m-1234.pth", "bytes": len(GOOD),
            "sha256": sha or hashlib.sha256(GOOD).hexdigest()}}}), encoding="utf-8")
        self.fetched: list[str] = []
        self.refreshed = 0
        self.body = GOOD
        self.fail: Exception | None = None
        self.gate: threading.Event | None = None
        self.jobs = Jobs()

    def fetcher(self, url: str, dest: Path, progress: Any) -> None:
        self.fetched.append(url)
        dest.write_bytes(self.body[: len(self.body) // 2])
        if self.gate is not None:
            self.gate.wait(5)
        progress(len(self.body) // 2)
        if self.fail is not None:
            raise self.fail
        dest.write_bytes(self.body)
        progress(len(self.body))

    def refresh(self) -> None:
        self.refreshed += 1

    def service(self, free: int = 10 * 1024**3, manifest: bool = True) -> AiSetupService:
        return AiSetupService(self.jobs, None, None, None, self.manifest if manifest else None, self.weights,
                              on_ready=lambda p, d: None, fetcher=self.fetcher, disk_free=lambda _p: free,
                              on_weights=self.refresh)

    def state(self, svc: AiSetupService, verify: bool = True) -> str:
        return svc.weights({"verify": verify})["files"][0]["state"]


def test_status_tells_missing_wrong_size_damaged_and_good(tmp_path: Path) -> None:
    s = Setup(tmp_path)
    svc = s.service()
    out = svc.weights({})
    assert out["can_repair"] is True and out["files"][0] == {
        "key": "mobilenet", "file": "m-1234.pth", "bytes": len(GOOD), "host": "download.pytorch.org",
        "state": "missing"}
    s.weights.mkdir()
    target = s.weights / "m-1234.pth"
    target.write_bytes(b"short")
    assert s.state(svc) == "wrong_size"
    target.write_bytes(b"x" * len(GOOD))
    assert s.state(svc, verify=False) == "ok"  # the size alone cannot tell
    assert s.state(svc) == "corrupt"
    target.write_bytes(GOOD)
    assert s.state(svc) == "ok"
    assert s.fetched == []  # looking never downloads


def test_repair_fetches_what_is_missing_and_reprobes_training(tmp_path: Path) -> None:
    s = Setup(tmp_path)
    svc = s.service()
    started = svc.repair_weights({})
    assert started["bytes"] == len(GOOD)
    info = wait(s.jobs, started["job_id"])
    assert info["status"] == "completed", info
    assert info["result"]["fetched"] == ["mobilenet"]
    assert (s.weights / "m-1234.pth").read_bytes() == GOOD
    assert s.state(svc) == "ok" and s.refreshed == 1
    assert not list(s.weights.glob("*.part"))
    # already good: nothing is downloaded or rewritten
    before = (s.weights / "m-1234.pth").stat().st_mtime_ns
    again = svc.repair_weights({})
    assert again["bytes"] == 0
    assert wait(s.jobs, again["job_id"])["result"]["fetched"] == []
    assert s.fetched == ["https://download.pytorch.org/models/m-1234.pth"]
    assert (s.weights / "m-1234.pth").stat().st_mtime_ns == before


def test_a_damaged_file_is_replaced_only_by_one_that_checks_out(tmp_path: Path) -> None:
    s = Setup(tmp_path)
    s.weights.mkdir()
    damaged = b"y" * len(GOOD)
    (s.weights / "m-1234.pth").write_bytes(damaged)
    svc = s.service()
    s.body = b"z" * len(GOOD)  # the download does not match the pin either
    info = wait(s.jobs, svc.repair_weights({})["job_id"])
    assert info["status"] == "failed" and info["error"]["code"] == AI_SETUP_FAILED
    assert info["error"]["reason"] == "weights"
    assert (s.weights / "m-1234.pth").read_bytes() == damaged  # left as it was, not swapped for another bad file
    assert not list(s.weights.glob("*.part")) and s.refreshed == 0
    s.body = GOOD
    info = wait(s.jobs, svc.repair_weights({})["job_id"])
    assert info["status"] == "completed"
    assert (s.weights / "m-1234.pth").read_bytes() == GOOD


def test_an_interrupted_download_leaves_no_partial_file(tmp_path: Path) -> None:
    s = Setup(tmp_path)
    s.fail = JobFailed(AI_SETUP_FAILED, "download failed", reason="network")
    svc = s.service()
    info = wait(s.jobs, svc.repair_weights({})["job_id"])
    assert info["status"] == "failed" and info["error"]["reason"] == "network"
    assert list(s.weights.iterdir()) == []
    assert s.state(svc) == "missing"


def test_cancel_stops_the_download_and_cleans_up(tmp_path: Path) -> None:
    s = Setup(tmp_path)
    s.gate = threading.Event()
    svc = s.service()
    job_id = svc.repair_weights({})["job_id"]
    time.sleep(0.05)
    s.jobs.cancel({"id": job_id})
    s.gate.set()
    info = wait(s.jobs, job_id)
    assert info["status"] == "cancelled", info
    assert list(s.weights.iterdir()) == [] and s.refreshed == 0


def test_no_second_download_while_one_runs_or_while_training(tmp_path: Path) -> None:
    s = Setup(tmp_path)
    s.gate = threading.Event()
    svc = s.service()
    first = svc.repair_weights({})["job_id"]
    with pytest.raises(RpcError) as e:
        svc.repair_weights({})
    assert e.value.data["code"] == AI_SETUP_BUSY
    s.gate.set()
    wait(s.jobs, first)
    assert len(s.fetched) == 1

    hold = threading.Event()
    s.jobs.start("train", "", lambda _j: hold.wait(5))
    try:
        with pytest.raises(RpcError) as e:
            svc.repair_weights({})
        assert e.value.data["code"] == AI_SETUP_BUSY
    finally:
        hold.set()


def test_refused_before_starting_without_pins_or_space(tmp_path: Path) -> None:
    s = Setup(tmp_path)
    dev = s.service(manifest=False)  # development build: no installer pins, so no download from here
    assert dev.weights({}) == {"can_repair": False, "reason": "no_manifest", "repairing": False, "files": []}
    with pytest.raises(RpcError) as e:
        dev.repair_weights({})
    assert e.value.data["code"] == AI_SETUP_UNAVAILABLE
    with pytest.raises(RpcError) as e:
        s.service(free=10).repair_weights({})
    assert e.value.data["code"] == AI_SETUP_NO_SPACE
    for bad in ({"verify": "yes"}, {"other": 1}):
        with pytest.raises(RpcError):
            s.service().weights(bad)
    with pytest.raises(RpcError):
        s.service().repair_weights({"offline_pack": 5})
    assert s.fetched == []


@pytest.mark.parametrize("name", ["../escape.pth", "..", "sub/m.pth", "m.exe", "C:m.pth"])
def test_a_file_name_that_leaves_the_weights_folder_is_refused(tmp_path: Path, name: str) -> None:
    s = Setup(tmp_path, name=name)
    svc = s.service()
    assert svc.weights({}) == {"can_repair": False, "reason": "manifest_unreadable", "repairing": False,
                               "files": []}
    with pytest.raises(RpcError) as e:
        svc.repair_weights({})
    assert e.value.data["code"] == AI_SETUP_FAILED
    assert s.fetched == [] and not (tmp_path / "escape.pth").exists()


def test_training_probes_the_weights_again(tmp_path: Path) -> None:
    from bt_forge_host.training import TrainingService

    tr = TrainingService(None, Jobs(), None, None, tmp_path)  # type: ignore[arg-type]
    tr._probe = {"pretrained": {"x": False}}
    tr.refresh_probe()
    assert tr._probe is None or tr._probe.get("pretrained") != {"x": False}
