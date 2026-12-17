"""NVIDIA GPU support for the installed Runtime Player (one of onnxruntime / onnxruntime-gpu, never both).

The installer ships the CPU build (``onnxruntime``). Both builds use the same module name, so they cannot be
installed side by side in one environment. On a computer with an NVIDIA driver the user can add the GPU pack:
``onnxruntime-gpu`` (same version as the bundled CPU build) and the NVIDIA CUDA / cuDNN libraries, installed into
their own folder (``--target``). When the pack is present and verified, the host puts that folder first on
``sys.path`` before anything imports onnxruntime, so exactly one build is loaded. Removing the folder returns to CPU.

Downloads come from PyPI (pypi.org / files.pythonhosted.org) through the uv executable bundled with the installer,
plus the TensorRT libraries for the TensorRT Execution Provider (BT-05.01.03) from NVIDIA's package index
(pypi.nvidia.com), one pinned package without dependencies. TensorRT is optional: when it cannot be downloaded or
does not start, the pack is kept with CUDA only. Nothing about the user, their models or pictures is sent.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

from biotensor_runtime.errors import RuntimeErrorCode, RuntimeFailure

MARKER = "gpu-pack.json"
# onnxruntime-gpu[cuda,cudnn] without its Python dependencies (numpy, protobuf … are already in the bundle).
NVIDIA_LIBS = [
    "nvidia-cuda-runtime~=13.0",
    "nvidia-cuda-nvrtc~=13.0",
    "nvidia-cublas~=13.0",
    "nvidia-cufft~=12.0",
    "nvidia-curand~=10.0",
    "nvidia-cudnn-cu13~=9.0",
]
# TensorRT 10 is what onnxruntime-gpu 1.32's TensorRT EP links to (nvinfer_10.dll); NVIDIA SLA, installed by the user.
TENSORRT_LIBS = "tensorrt-cu13-libs==10.16.1.11"
NVIDIA_INDEX = "https://pypi.nvidia.com"
TENSORRT_DIR = "tensorrt_libs"
NEEDED_FREE_BYTES = 10 * 1024**3  # download + unpacked pack (~3 GB, ~5.5 GB with TensorRT) with room to spare


def nvidia_driver_present() -> bool:
    """True when an NVIDIA display driver is installed (nvcuda.dll ships with the driver, not with CUDA)."""
    if sys.platform != "win32":
        return shutil.which("nvidia-smi") is not None
    system_root = os.environ.get("SystemRoot", r"C:\Windows")
    return (Path(system_root) / "System32" / "nvcuda.dll").is_file()


def pack_dir(home: Path) -> Path:
    return Path(home) / "gpu-pack"


def read_marker(home: Path) -> dict[str, Any] | None:
    try:
        data = json.loads((pack_dir(home) / MARKER).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) and data.get("verified") is True else None


def activate(home: Path | None) -> bool:
    """Call before onnxruntime is imported. Puts a verified pack first on sys.path; returns True when it did."""
    if home is None or "onnxruntime" in sys.modules:
        return False
    marker = read_marker(home)
    if marker is None:
        return False
    folder = str(pack_dir(home))
    if folder not in sys.path:
        sys.path.insert(0, folder)
    add_tensorrt_dlls(pack_dir(home))
    return True


def add_tensorrt_dlls(folder: Path) -> bool:
    """Let ONNX Runtime's TensorRT EP find nvinfer_10 in the pack (it loads it by name, so PATH is needed too)."""
    libs = Path(folder) / TENSORRT_DIR
    if not libs.is_dir():
        return False
    if hasattr(os, "add_dll_directory"):
        os.add_dll_directory(str(libs))
    path = os.environ.get("PATH", "")
    if str(libs) not in path.split(os.pathsep):
        os.environ["PATH"] = str(libs) + os.pathsep + path
    return True


def _probe_script(folder: Path, provider: str = "CUDAExecutionProvider") -> str:
    """Runs in a fresh Python: load the pack's onnxruntime and run one tiny model on ``provider``."""
    providers = [provider, "CPUExecutionProvider"] if provider == "CUDAExecutionProvider" else [provider, "CUDAExecutionProvider"]
    return (
        "import sys, os, json, base64\n"
        f"sys.path.insert(0, {str(folder)!r})\n"
        f"libs = os.path.join({str(folder)!r}, {TENSORRT_DIR!r})\n"
        "if os.path.isdir(libs):\n"
        "    os.add_dll_directory(libs) if hasattr(os, 'add_dll_directory') else None\n"
        "    os.environ['PATH'] = libs + os.pathsep + os.environ.get('PATH', '')\n"
        "import numpy as np\n"
        "import onnxruntime as ort\n"
        "if hasattr(ort, 'preload_dlls'):\n"
        "    ort.preload_dlls()\n"
        f"model = base64.b64decode({_identity_b64()!r})\n"
        "so = ort.SessionOptions(); so.log_severity_level = 3\n"
        f"s = ort.InferenceSession(model, sess_options=so, providers={providers!r})\n"
        "s.run(None, {'x': np.ones([1], dtype=np.float32)})\n"
        "print(json.dumps({'version': ort.__version__, 'provider': s.get_providers()[0]}))\n"
    )


def _identity_b64() -> str:
    """A one-node ONNX graph (y = Identity(x), float [1]) written by hand in protobuf wire format."""

    def varint(n: int) -> bytes:
        out = bytearray()
        while True:
            b = n & 0x7F
            n >>= 7
            out.append(b | (0x80 if n else 0))
            if not n:
                return bytes(out)

    def field(num: int, wire: int, payload: bytes | int) -> bytes:
        key = varint((num << 3) | wire)
        if wire == 0:
            return key + varint(int(payload))
        assert isinstance(payload, bytes)
        return key + varint(len(payload)) + payload

    def value_info(name: str) -> bytes:
        dim = field(1, 0, 1)  # dim_value 1
        shape = field(1, 2, dim)  # TensorShapeProto.dim
        tensor = field(1, 0, 1) + field(2, 2, shape)  # elem_type FLOAT, shape
        type_proto = field(1, 2, tensor)  # TypeProto.tensor_type
        return field(1, 2, name.encode()) + field(2, 2, type_proto)

    node = field(1, 2, b"x") + field(2, 2, b"y") + field(4, 2, b"Identity")
    graph = field(1, 2, node) + field(2, 2, b"probe") + field(11, 2, value_info("x")) + field(12, 2, value_info("y"))
    opset = field(1, 2, b"") + field(2, 0, 13)
    model = field(1, 0, 8) + field(7, 2, graph) + field(8, 2, opset)  # ir_version 8, graph, opset_import
    import base64

    return base64.b64encode(model).decode()


class GpuPackInstaller:
    """Installs the GPU pack into a temporary folder, proves CUDA starts, then swaps it in. One run at a time."""

    def __init__(
        self,
        home: Path,
        *,
        uv: Path | None,
        python: str = sys.executable,
        run: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
        disk_free: Callable[[Path], int] = lambda p: shutil.disk_usage(p).free,
    ) -> None:
        self.home, self.uv, self.python = Path(home), uv, python
        self._run, self._disk_free = run, disk_free
        self._lock = threading.Lock()

    def status(self) -> dict[str, Any]:
        marker = read_marker(self.home)
        return {
            "nvidia_driver": nvidia_driver_present(),
            "installed": marker is not None,
            "version": marker.get("onnxruntime") if marker else None,
            "tensorrt": bool(marker and marker.get("tensorrt")),
            "can_install": self.uv is not None and Path(self.uv).is_file(),
        }

    def install(self, ort_version: str, progress: Callable[[str, int], None]) -> dict[str, Any]:
        if not self._lock.acquire(blocking=False):
            raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, "The GPU pack is already being installed.", 409)
        try:
            return self._install(ort_version, progress)
        finally:
            self._lock.release()

    def _install(self, ort_version: str, progress: Callable[[str, int], None]) -> dict[str, Any]:
        if self.uv is None or not Path(self.uv).is_file():
            raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, "This copy of the Runtime cannot install the GPU pack.")
        if not nvidia_driver_present():
            raise RuntimeFailure(RuntimeErrorCode.SOURCE_UNAVAILABLE, "No NVIDIA driver was found on this computer.")
        self.home.mkdir(parents=True, exist_ok=True)
        if self._disk_free(self.home) < NEEDED_FREE_BYTES:
            raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, "Not enough free disk space for the GPU pack (10 GB needed).", 507)
        tmp = Path(tempfile.mkdtemp(prefix="gpu-pack-", dir=self.home))
        cache = Path(tempfile.mkdtemp(prefix="gpu-cache-", dir=self.home))
        try:
            env = {**os.environ, "UV_CACHE_DIR": str(cache), "UV_NO_CONFIG": "1", "UV_PYTHON_DOWNLOADS": "never"}
            common = [str(self.uv), "pip", "install", "--no-config", "--python", self.python, "--target", str(tmp)]
            progress("onnxruntime-gpu", 10)
            self._uv([*common, "--no-deps", f"onnxruntime-gpu=={ort_version}"], env)
            progress("nvidia", 30)
            self._uv([*common, *NVIDIA_LIBS], env)
            progress("tensorrt", 60)
            trt_tmp = Path(tempfile.mkdtemp(prefix="gpu-trt-", dir=self.home))
            try:
                trt_args = [str(self.uv), "pip", "install", "--no-config", "--python", self.python, "--target", str(trt_tmp)]
                self._uv([*trt_args, "--no-deps", "--index-url", NVIDIA_INDEX, TENSORRT_LIBS], env)
                if (trt_tmp / TENSORRT_DIR).is_dir():
                    shutil.move(str(trt_tmp / TENSORRT_DIR), str(tmp / TENSORRT_DIR))
            except RuntimeFailure:
                pass  # TensorRT is optional: the pack works with CUDA alone
            finally:
                shutil.rmtree(trt_tmp, ignore_errors=True)
            progress("verify", 85)
            info = self._probe(tmp, "CUDAExecutionProvider")
            if not info or info.get("provider") != "CUDAExecutionProvider":
                raise RuntimeFailure(
                    RuntimeErrorCode.NO_USABLE_MODEL,
                    "The GPU libraries were downloaded but CUDA could not start here (update the NVIDIA driver). Nothing was changed.",
                )
            tensorrt = False
            if (tmp / TENSORRT_DIR).is_dir():
                trt = self._probe(tmp, "TensorrtExecutionProvider")
                tensorrt = bool(trt and trt.get("provider") == "TensorrtExecutionProvider")
                if not tensorrt:
                    shutil.rmtree(tmp / TENSORRT_DIR, ignore_errors=True)  # does not start here: keep CUDA only
            marker = {"verified": True, "onnxruntime": info["version"], "tensorrt": tensorrt}
            (tmp / MARKER).write_text(json.dumps(marker), encoding="utf-8")
            final = pack_dir(self.home)
            old = final.with_name("gpu-pack.old")
            shutil.rmtree(old, ignore_errors=True)
            if final.exists():
                final.rename(old)
            tmp.rename(final)
            shutil.rmtree(old, ignore_errors=True)
            progress("done", 100)
            return {"installed": True, "version": info["version"], "tensorrt": tensorrt, "restart_required": True}
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
            shutil.rmtree(cache, ignore_errors=True)

    def _probe(self, folder: Path, provider: str) -> dict[str, Any] | None:
        try:
            probe = self._run(
                [self.python, "-I", "-c", _probe_script(folder, provider)], capture_output=True, text=True, timeout=600, check=False
            )
        except (OSError, subprocess.TimeoutExpired):
            return None
        if probe.returncode != 0:
            return None
        try:
            info = json.loads(probe.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            return None
        return info if isinstance(info, dict) else None

    def _uv(self, args: list[str], env: dict[str, str]) -> None:
        try:
            r = self._run(args, capture_output=True, text=True, timeout=3600, check=False, env=env)
        except (OSError, subprocess.TimeoutExpired):
            r = None
        if r is None or r.returncode != 0:
            raise RuntimeFailure(
                RuntimeErrorCode.SOURCE_UNAVAILABLE,
                "The GPU pack could not be downloaded (check the internet connection). Nothing was changed.",
            )

    def remove(self) -> dict[str, Any]:
        shutil.rmtree(pack_dir(self.home), ignore_errors=True)
        return {"installed": False, "restart_required": True}
