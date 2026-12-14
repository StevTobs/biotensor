"""BT-04.02 Hardware check: parsing, CUDA compatibility, recommendations, benchmark job."""
from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import pytest

from bt_forge_host import hardware as hw
from bt_forge_host.hardware import (
    GIB,
    HardwareService,
    cuda_status,
    estimate,
    parse_devices,
    parse_nvidia_smi,
    recommend,
)
from bt_forge_host.jobs import Job, JobFailed, Jobs
from bt_forge_host.rpc import RpcError

SMI_CSV = "NVIDIA GeForce RTX 5050 Laptop GPU, 8151, 7800, 591.44, 12.0\n"
SMI_HEAD = "| NVIDIA-SMI 591.44    Driver Version: 591.44    CUDA Version: 13.1     |"


def wait(jobs: Jobs, job_id: str, timeout: float = 5.0) -> dict[str, Any]:
    end = time.time() + timeout
    while time.time() < end:
        info = jobs.get({"id": job_id})
        if info["status"] != "running":
            return info
        time.sleep(0.01)
    raise AssertionError("job did not finish")


def gpu(**kw: Any) -> dict[str, Any]:
    return {**parse_nvidia_smi(SMI_CSV, SMI_HEAD)[0], **kw}


# ------------------------------------------------------------------ parsing


def test_parse_nvidia_smi() -> None:
    g = parse_nvidia_smi(SMI_CSV, SMI_HEAD)
    assert g == [{"vendor": "NVIDIA", "name": "NVIDIA GeForce RTX 5050 Laptop GPU", "vram_bytes": 8151 * 1024**2,
                  "vram_free_bytes": 7800 * 1024**2, "driver": "591.44", "compute_capability": 12.0,
                  "driver_cuda": "13.1"}]


def test_parse_nvidia_smi_tolerates_garbage_and_na() -> None:
    assert parse_nvidia_smi("", "") == []
    assert parse_nvidia_smi("garbage\n,,,\n", "") == []
    g = parse_nvidia_smi("Old GPU, [N/A], [N/A], 400.1, [N/A]", "")[0]
    assert g["vram_bytes"] is None and g["compute_capability"] is None and g["driver_cuda"] is None


def test_parse_devices_finds_npu_by_class_and_by_name() -> None:
    text = ('{"video":[{"Name":"Intel(R) Arc(TM) Graphics","DriverVersion":"32.0"},'
            '{"Name":"NVIDIA GeForce RTX 5050","DriverVersion":"32.0.15.9144"}],'
            '"accel":{"Name":"Intel(R) AI Boost"}}')
    d = parse_devices(text)
    assert [v["name"] for v in d["video"]] == ["Intel(R) Arc(TM) Graphics", "NVIDIA GeForce RTX 5050"]
    assert d["accelerators"] == [{"name": "Intel(R) AI Boost"}]
    assert parse_devices("not json") == {"video": [], "accelerators": []}
    assert parse_devices("") == {"video": [], "accelerators": []}


def test_real_probes_never_raise(tmp_path: Path) -> None:
    assert hw.cpu_info()["logical_cores"] >= 1
    ram = hw.ram_info()
    assert ram["total_bytes"] >= ram["available_bytes"] >= 0
    assert hw.disk_info(tmp_path / "does" / "not" / "exist")["total_bytes"] > 0
    assert isinstance(hw.nvidia_gpus(), list)


def test_missing_tool_gives_empty_value(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(hw.shutil, "which", lambda _n: None)
    assert hw.nvidia_gpus() == []
    assert hw._run(["definitely-not-a-real-command-bt"]) == ""


# ------------------------------------------------------------------ CUDA compatibility (BT-04.02.05)


@pytest.mark.parametrize(("g", "engine", "state"), [
    (None, {}, "no_gpu"),
    ({"compute_capability": 6.1}, {"available": True}, "gpu_too_old"),
    ({"compute_capability": 12.0}, {"available": False}, "engine_missing"),
    ({"compute_capability": 12.0}, {"available": True, "device": "cuda", "cuda": "13.0"}, "ok"),
    ({"compute_capability": 12.0}, {"available": True, "device": "cpu", "torch": "2.14.0+cpu"}, "cpu_build"),
    ({"compute_capability": 12.0, "driver_cuda": "11.8"},
     {"available": True, "device": "cpu", "torch": "2.14.0+cu130", "cuda": "13.0"}, "driver_too_old"),
])
def test_cuda_status(g: dict[str, Any] | None, engine: dict[str, Any], state: str) -> None:
    assert cuda_status(g, engine)["state"] == state


# ------------------------------------------------------------------ recommendations


def facts(vram: float | None = 8, ram: float = 16, disk: float = 100, state: str = "ok",
          avail: float = 8) -> dict[str, Any]:
    gpus = [gpu(vram_bytes=int(vram * GIB))] if vram is not None else []
    return {"gpus": gpus, "cuda": {"state": state if gpus else "no_gpu"},
            "ram": {"total_bytes": int(ram * GIB), "available_bytes": int(avail * GIB)},
            "disk": {"free_bytes": int(disk * GIB)}}


def test_recommend_gpu_sizes() -> None:
    r = recommend(facts(vram=8))
    assert (r["device"], r["batch_size"], r["image_size"], r["architecture"]) == ("cuda", 32, 320, "resnet18")
    assert r["cpu_fallback"] is False and r["warnings"] == []
    assert recommend(facts(vram=16))["batch_size"] == 64
    small = recommend(facts(vram=4))
    assert (small["batch_size"], small["image_size"], small["architecture"]) == (16, 224, "mobilenet_v3_large")


def test_recommend_cpu_fallback_with_reason() -> None:
    r = recommend(facts(vram=None, ram=8))
    assert (r["device"], r["cpu_fallback"], r["fallback_reason"], r["batch_size"]) == ("cpu", True, "no_gpu", 8)
    r = recommend(facts(vram=8, state="cpu_build"))
    assert r["device"] == "cpu" and r["fallback_reason"] == "cpu_build"
    assert {"code": "gpu_unused", "reason": "cpu_build"} in r["warnings"]


def test_recommend_memory_warnings() -> None:
    codes = {w["code"] for w in recommend(facts(vram=2, ram=4, disk=3, avail=1))["warnings"]}
    assert codes == {"low_ram", "low_vram", "low_disk", "ram_busy"}


def test_benchmark_caps_batch() -> None:
    bench = {"device": "cuda", "batch_ok": 8}
    assert recommend(facts(vram=8), bench)["batch_size"] == 8
    assert recommend(facts(vram=8), {"device": "cpu", "batch_ok": 2})["batch_size"] == 32  # other device: ignored


def test_estimate() -> None:
    assert estimate(None, 100, 10) is None
    e = estimate({"train_images_per_second": 100.0, "inference_fps": 50.0}, 1000, 20)
    assert e == {"train_seconds": 250, "images": 1000, "epochs": 20, "inference_fps": 50.0, "approximate": True}
    assert estimate({"train_images_per_second": 100.0}, 0, 20)["train_seconds"] is None


# ------------------------------------------------------------------ service


class FakeTraining:
    def __init__(self, available: bool = True, result: dict[str, Any] | None = None,
                 fail: JobFailed | None = None) -> None:
        self.available, self.result, self.fail, self.calls = available, result, fail, []

    def _available(self) -> bool:
        return self.available

    def options(self, _p: dict[str, Any]) -> dict[str, Any]:
        return {"available": self.available, "device": "cuda", "cuda": "13.0", "torch": "2.14.0+cu130"}

    def _run_once(self, job: Job, *args: str) -> dict[str, Any]:
        self.calls.append(args)
        if self.fail:
            raise self.fail
        return {"event": "result", **(self.result or {})}


def service(tmp_path: Path, training: Any = None, **kw: Any) -> tuple[HardwareService, Jobs, list[int]]:
    jobs, count = Jobs(), [0]

    def collect() -> dict[str, Any]:
        count[0] += 1
        return {**facts(**kw), "cpu": {"name": "Test CPU", "logical_cores": 8}}

    return HardwareService(jobs, training or FakeTraining(), tmp_path, collect=collect), jobs, count


def test_info_combines_facts_and_caches(tmp_path: Path) -> None:
    svc, _jobs, count = service(tmp_path)
    info = svc.info({})
    assert info["cuda"]["state"] == "ok" and info["recommended"]["device"] == "cuda"
    assert info["engine"]["available"] is True and info["benchmark"] is None
    svc.info({})
    assert count[0] == 1
    svc.info({"refresh": True})
    assert count[0] == 2
    with pytest.raises(RpcError):
        svc.info({"refresh": "yes"})


def test_benchmark_job_stores_result_and_caps_batch(tmp_path: Path) -> None:
    training = FakeTraining(result={"device": "cuda", "batch_ok": 4, "train_images_per_second": 200.0,
                                    "inference_fps": 90.0})
    svc, jobs, _ = service(tmp_path, training)
    job = svc.benchmark({"device": "auto", "architecture": "resnet18", "image_size": 320, "batch_size": 16})
    done = wait(jobs, job["job_id"])
    assert done["status"] == "completed" and done["result"]["batch_ok"] == 4
    assert training.calls[0] == ("benchmark", "--device", "auto", "--architecture", "resnet18",
                                 "--image-size", "320", "--batch", "16")
    assert svc.info({})["recommended"]["batch_size"] == 4
    assert svc.estimate({"images": 400, "epochs": 10})["estimate"]["train_seconds"] == 25


@pytest.mark.parametrize("params", [
    {"device": "tpu"}, {"architecture": "../evil"}, {"image_size": 10}, {"batch_size": 0},
    {"batch_size": True}, {"image_size": "224"},
])
def test_benchmark_rejects_bad_params(tmp_path: Path, params: dict[str, Any]) -> None:
    svc, _jobs, _ = service(tmp_path)
    with pytest.raises(RpcError):
        svc.benchmark(params)


def test_benchmark_needs_engine_and_one_at_a_time(tmp_path: Path) -> None:
    svc, _jobs, _ = service(tmp_path, FakeTraining(available=False))
    with pytest.raises(RpcError) as e:
        svc.benchmark({})
    assert e.value.data["code"] == hw.BENCH_UNAVAILABLE
    import threading
    gate = threading.Event()
    svc2, jobs2, _ = service(tmp_path)
    jobs2.start("train", "p", lambda j: gate.wait(5))
    with pytest.raises(RpcError) as e:
        svc2.benchmark({})
    assert e.value.data["code"] == hw.BENCH_RUNNING
    gate.set()


def test_benchmark_failure_has_stable_code(tmp_path: Path) -> None:
    svc, jobs, _ = service(tmp_path, FakeTraining(fail=JobFailed("BT-ENG-2205", "boom", engine_code="BT-ENG-3006")))
    done = wait(jobs, svc.benchmark({})["job_id"])
    assert done["status"] == "failed"
    assert done["error"]["code"] == hw.BENCH_FAILED and done["error"]["engine_code"] == "BT-ENG-3006"
    assert svc.last_benchmark is None


def test_estimate_validates(tmp_path: Path) -> None:
    svc, _jobs, _ = service(tmp_path)
    assert svc.estimate({"images": 10, "epochs": 5}) == {"estimate": None}
    for bad in ({"images": -1}, {"epochs": 1000}, {"images": "10"}):
        with pytest.raises(RpcError):
            svc.estimate(bad)
