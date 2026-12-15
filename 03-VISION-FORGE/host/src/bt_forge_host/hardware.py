"""Hardware check (BT-04.02): what this computer has, whether it suits training, and what to use.

Detection runs locally and never leaves the machine. Every probe is best effort: a missing tool
(no nvidia-smi, no PowerShell) gives an empty value, never an error. Recommendations are pure
functions of the collected facts, so they are tested without real hardware.
"""
from __future__ import annotations

import contextlib
import ctypes
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .jobs import Job, JobFailed, Jobs
from .rpc import INVALID_PARAMS, RpcError, app_error

GIB = 1024**3
PROBE_TIMEOUT = 20
BENCH_TIMEOUT = 300
CACHE_SECONDS = 30
# PyTorch cu130 wheels run on compute capability 7.5 (Turing) and newer.
MIN_COMPUTE_CAPABILITY = 7.5
# Recommended minimums for comfortable classification training.
MIN_RAM = 8 * GIB
MIN_VRAM = 4 * GIB
MIN_DISK = 10 * GIB
ACCELERATOR_HINTS = re.compile(r"\b(NPU|AI Boost|Neural|Hexagon|Ryzen AI)\b", re.I)
BENCH_UNAVAILABLE = "BT-ENG-2601"
BENCH_RUNNING = "BT-ENG-2602"
BENCH_FAILED = "BT-ENG-2603"
ARCHITECTURES = {"mobilenet_v3_large", "resnet18"}


def _run(cmd: list[str], timeout: int = PROBE_TIMEOUT) -> str:
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace",  # noqa: S603
                             timeout=timeout, creationflags=flags, check=False)
    except (OSError, subprocess.SubprocessError):
        return ""
    return out.stdout if out.returncode == 0 else ""


# ---------------------------------------------------------------------- probes


def cpu_info() -> dict[str, Any]:
    name = ""
    if sys.platform == "win32":
        with contextlib.suppress(OSError):
            import winreg

            key = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")
            name = str(winreg.QueryValueEx(key, "ProcessorNameString")[0]).strip()
    return {"name": name or platform.processor() or "", "logical_cores": os.cpu_count() or 0,
            "architecture": platform.machine()}


def ram_info() -> dict[str, int]:
    if sys.platform == "win32":
        class MemoryStatus(ctypes.Structure):
            _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                        ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                        ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                        ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                        ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]

        st = MemoryStatus()
        st.dwLength = ctypes.sizeof(MemoryStatus)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st)):  # type: ignore[attr-defined]
            return {"total_bytes": int(st.ullTotalPhys), "available_bytes": int(st.ullAvailPhys)}
        return {"total_bytes": 0, "available_bytes": 0}
    with contextlib.suppress(OSError, ValueError):
        page = os.sysconf("SC_PAGE_SIZE")
        return {"total_bytes": page * os.sysconf("SC_PHYS_PAGES"),
                "available_bytes": page * os.sysconf("SC_AVPHYS_PAGES")}
    return {"total_bytes": 0, "available_bytes": 0}


def disk_info(path: Path) -> dict[str, Any]:
    probe = path
    while not probe.exists() and probe.parent != probe:
        probe = probe.parent
    try:
        usage = shutil.disk_usage(probe)
    except OSError:
        return {"path": str(path), "total_bytes": 0, "free_bytes": 0}
    return {"path": str(path), "total_bytes": int(usage.total), "free_bytes": int(usage.free)}


def parse_nvidia_smi(csv_text: str, header_text: str) -> list[dict[str, Any]]:
    """`nvidia-smi --query-gpu=name,memory.total,memory.free,driver_version,compute_cap
    --format=csv,noheader,nounits` plus the plain `nvidia-smi` banner (for the driver's CUDA version)."""
    m = re.search(r"CUDA Version:\s*([0-9]+\.[0-9]+)", header_text)
    driver_cuda = m.group(1) if m else None
    gpus = []
    for line in csv_text.splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 5 or not parts[0]:
            continue

        def num(s: str) -> float | None:
            try:
                return float(s)
            except ValueError:
                return None

        total, free, cc = num(parts[1]), num(parts[2]), num(parts[4])
        gpus.append({"vendor": "NVIDIA", "name": parts[0][:120],
                     "vram_bytes": int(total * 1024**2) if total is not None else None,
                     "vram_free_bytes": int(free * 1024**2) if free is not None else None,
                     "driver": parts[3][:40], "compute_capability": cc, "driver_cuda": driver_cuda})
    return gpus


def nvidia_gpus() -> list[dict[str, Any]]:
    exe = shutil.which("nvidia-smi")
    if not exe:
        return []
    csv_text = _run([exe, "--query-gpu=name,memory.total,memory.free,driver_version,compute_cap",
                     "--format=csv,noheader,nounits"])
    return parse_nvidia_smi(csv_text, _run([exe])) if csv_text else []


def parse_devices(json_text: str) -> dict[str, list[dict[str, Any]]]:
    """Output of the PowerShell CIM query below: video controllers and compute accelerators (NPU)."""
    try:
        data = json.loads(json_text) if json_text.strip() else {}
    except ValueError:
        return {"video": [], "accelerators": []}

    def as_list(v: Any) -> list[dict[str, Any]]:
        if isinstance(v, dict):
            return [v]
        return [x for x in v if isinstance(x, dict)] if isinstance(v, list) else []

    video = [{"name": str(v.get("Name") or "")[:120], "driver": str(v.get("DriverVersion") or "")[:40]}
             for v in as_list(data.get("video")) if v.get("Name")]
    accel = [{"name": str(a.get("Name") or "")[:120]} for a in as_list(data.get("accel")) if a.get("Name")]
    accel += [{"name": v["name"]} for v in video if ACCELERATOR_HINTS.search(v["name"])]
    return {"video": video, "accelerators": accel}


_CIM = ("$v=Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion;"
        "$a=Get-CimInstance Win32_PnPEntity -Filter \"PNPClass='ComputeAccelerator'\" | Select-Object Name;"
        "@{video=@($v);accel=@($a)} | ConvertTo-Json -Depth 3 -Compress")


def windows_devices() -> dict[str, list[dict[str, Any]]]:
    if sys.platform != "win32":
        return {"video": [], "accelerators": []}
    return parse_devices(_run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", _CIM]))


# ---------------------------------------------------------------------- recommendations


def cuda_status(gpu: dict[str, Any] | None, engine: dict[str, Any]) -> dict[str, Any]:
    """BT-04.02.05: can the installed PyTorch use this GPU?"""
    if gpu is None:
        return {"state": "no_gpu"}
    cc = gpu.get("compute_capability")
    if isinstance(cc, (int, float)) and cc < MIN_COMPUTE_CAPABILITY:
        return {"state": "gpu_too_old", "compute_capability": cc, "required": MIN_COMPUTE_CAPABILITY}
    if not engine.get("available"):
        return {"state": "engine_missing"}
    built = engine.get("cuda")
    if engine.get("device") == "cuda":
        return {"state": "ok", "torch_cuda": built, "driver_cuda": gpu.get("driver_cuda")}
    torch_ver = str(engine.get("torch") or "")
    if "+cpu" in torch_ver or not built:
        return {"state": "cpu_build", "torch": torch_ver}
    return {"state": "driver_too_old", "torch_cuda": built, "driver_cuda": gpu.get("driver_cuda")}


def recommend(info: dict[str, Any], bench: dict[str, Any] | None = None) -> dict[str, Any]:
    """Pure: device, batch, image size and model from the collected facts (BT-04.02.09-12, .16)."""
    gpus = info.get("gpus") or []
    gpu = gpus[0] if gpus else None
    cuda = info.get("cuda") or {"state": "no_gpu"}
    use_gpu = cuda.get("state") == "ok"
    vram = int((gpu or {}).get("vram_bytes") or 0)
    ram = int((info.get("ram") or {}).get("total_bytes") or 0)
    disk_free = int((info.get("disk") or {}).get("free_bytes") or 0)

    if use_gpu:
        batch = 64 if vram >= 12 * GIB else 32 if vram >= 6 * GIB else 16 if vram >= 4 * GIB else 8
        image = 320 if vram >= 8 * GIB else 224
        model = "resnet18" if vram >= 6 * GIB else "mobilenet_v3_large"
    else:
        batch = 16 if ram >= 16 * GIB else 8
        image = 224
        model = "mobilenet_v3_large"
    if bench and isinstance(bench.get("batch_ok"), int) and bench.get("device") == ("cuda" if use_gpu else "cpu"):
        batch = max(1, min(batch, int(bench["batch_ok"])))

    warnings: list[dict[str, Any]] = []
    if ram and ram < MIN_RAM:
        warnings.append({"code": "low_ram", "have": ram, "need": MIN_RAM})
    if use_gpu and vram and vram < MIN_VRAM:
        warnings.append({"code": "low_vram", "have": vram, "need": MIN_VRAM})
    if disk_free and disk_free < MIN_DISK:
        warnings.append({"code": "low_disk", "have": disk_free, "need": MIN_DISK})
    avail = int((info.get("ram") or {}).get("available_bytes") or 0)
    if avail and avail < 2 * GIB:
        warnings.append({"code": "ram_busy", "have": avail, "need": 2 * GIB})
    if not use_gpu and gpu is not None:
        warnings.append({"code": "gpu_unused", "reason": cuda.get("state")})
    return {"device": "cuda" if use_gpu else "cpu", "cpu_fallback": not use_gpu,
            "fallback_reason": None if use_gpu else cuda.get("state"),
            "batch_size": batch, "image_size": image, "architecture": model, "warnings": warnings}


def estimate(bench: dict[str, Any] | None, images: int, epochs: int) -> dict[str, Any] | None:
    """BT-04.02.14-15: training time and inference speed from a benchmark (synthetic, so approximate)."""
    if not bench or not bench.get("train_images_per_second"):
        return None
    ips = float(bench["train_images_per_second"])
    # Training reads every image each epoch, plus ~25% for validation and data loading.
    seconds = images * epochs / ips * 1.25 if images > 0 else None
    return {"train_seconds": round(seconds) if seconds is not None else None, "images": images, "epochs": epochs,
            "inference_fps": bench.get("inference_fps"), "approximate": True}


# ---------------------------------------------------------------------- service


class HardwareService:
    def __init__(self, jobs: Jobs, training: Any, data_dir: Path, projects_dir: Callable[[], Path] | None = None,
                 collect: Callable[[], dict[str, Any]] | None = None) -> None:
        self.jobs = jobs
        self.training = training
        self.data_dir = data_dir
        self.projects_dir = projects_dir
        self._collect = collect or self._collect_real
        self._cache: tuple[float, dict[str, Any]] | None = None
        self._lock = threading.Lock()
        self.last_benchmark: dict[str, Any] | None = None

    def _collect_real(self) -> dict[str, Any]:
        target = self.projects_dir() if self.projects_dir else self.data_dir
        devices = windows_devices()
        return {"cpu": cpu_info(), "ram": ram_info(), "disk": disk_info(target), "gpus": nvidia_gpus(),
                "video": devices["video"], "accelerators": devices["accelerators"],
                "os": f"{platform.system()} {platform.release()} ({platform.version()})"}

    def info(self, params: dict[str, Any]) -> dict[str, Any]:
        refresh = params.get("refresh", False)
        if not isinstance(refresh, bool):
            raise RpcError(INVALID_PARAMS, "refresh must be true or false")
        with self._lock:
            if refresh or self._cache is None or time.monotonic() - self._cache[0] > CACHE_SECONDS:
                self._cache = (time.monotonic(), self._collect())
            facts = dict(self._cache[1])
        engine = self.training.options({}) if self.training else {"available": False}
        gpus = facts.get("gpus") or []
        facts["engine"] = {k: engine.get(k) for k in ("available", "device", "torch", "cuda", "gpu", "vram_bytes",
                                                      "cpu_threads", "reason")}
        facts["cuda"] = cuda_status(gpus[0] if gpus else None, engine)
        facts["recommended"] = recommend(facts, self.last_benchmark)
        facts["benchmark"] = self.last_benchmark
        return facts

    def benchmark(self, params: dict[str, Any]) -> dict[str, Any]:
        device = params.get("device", "auto")
        arch = params.get("architecture", "mobilenet_v3_large")
        size = params.get("image_size", 224)
        batch = params.get("batch_size", 32)
        if device not in ("auto", "cuda", "cpu") or arch not in ARCHITECTURES:
            raise RpcError(INVALID_PARAMS, "unknown device or architecture")
        for v, lo, hi in ((size, 64, 640), (batch, 1, 512)):
            if not isinstance(v, int) or isinstance(v, bool) or not lo <= v <= hi:
                raise RpcError(INVALID_PARAMS, "image_size or batch_size is out of range")
        if not self.training or not self.training._available():
            raise app_error(BENCH_UNAVAILABLE, "the AI engine is not installed")
        if self.jobs.running("benchmark") or self.jobs.running("train"):
            raise app_error(BENCH_RUNNING, "a benchmark or training is already running")

        def work(job: Job) -> dict[str, Any]:
            try:
                result = self.training._run_once(job, "benchmark", "--device", device, "--architecture", arch,
                                                 "--image-size", str(size), "--batch", str(batch))
            except JobFailed as exc:
                raise JobFailed(BENCH_FAILED, exc.payload.get("message", "benchmark failed"),
                                engine_code=exc.payload.get("engine_code")) from None
            result.pop("event", None)
            self.last_benchmark = result
            return result

        job = self.jobs.start("benchmark", "", work)
        return {"job_id": job.id}

    def estimate(self, params: dict[str, Any]) -> dict[str, Any]:
        images, epochs = params.get("images", 0), params.get("epochs", 20)
        for v, hi in ((images, 10_000_000), (epochs, 300)):
            if not isinstance(v, int) or isinstance(v, bool) or not 0 <= v <= hi:
                raise RpcError(INVALID_PARAMS, "images or epochs is out of range")
        return {"estimate": estimate(self.last_benchmark, images, epochs)}

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        return {"hardware.info": self.info, "hardware.benchmark": self.benchmark, "hardware.estimate": self.estimate}
