"""NVIDIA GPU support for the installed Runtime Player (one of onnxruntime / onnxruntime-gpu, never both).

The installer ships the CPU build (``onnxruntime``). Both builds use the same module name, so they cannot be
installed side by side in one environment. On a computer with an NVIDIA driver the user can add the GPU pack:
``onnxruntime-gpu`` (same version as the bundled CPU build) and the NVIDIA CUDA / cuDNN libraries, installed into
their own folder (``--target``). When the pack is present and verified, the host puts that folder first on
``sys.path`` before anything imports onnxruntime, so exactly one build is loaded. Removing the folder returns to CPU.

Downloads come from PyPI only (pypi.org / files.pythonhosted.org), through the uv executable bundled with the
installer. Nothing about the user, their models or pictures is sent.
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
NEEDED_FREE_BYTES = 6 * 1024**3  # download + unpacked pack (~3 GB) with room to spare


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
    return True


def _probe_script(folder: Path) -> str:
    """Runs in a fresh Python: load the pack's onnxruntime and run one tiny model on the CUDA provider."""
    return (
        "import sys, json, base64\n"
        f"sys.path.insert(0, {str(folder)!r})\n"
        "import numpy as np\n"
        "import onnxruntime as ort\n"
        "if hasattr(ort, 'preload_dlls'):\n"
        "    ort.preload_dlls()\n"
        f"model = base64.b64decode({_identity_b64()!r})\n"
        "so = ort.SessionOptions(); so.log_severity_level = 3\n"
        "s = ort.InferenceSession(model, sess_options=so, providers=['CUDAExecutionProvider', 'CPUExecutionProvider'])\n"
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
            raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, "Not enough free disk space for the GPU pack (6 GB needed).", 507)
        tmp = Path(tempfile.mkdtemp(prefix="gpu-pack-", dir=self.home))
        cache = Path(tempfile.mkdtemp(prefix="gpu-cache-", dir=self.home))
        try:
            env = {**os.environ, "UV_CACHE_DIR": str(cache), "UV_NO_CONFIG": "1", "UV_PYTHON_DOWNLOADS": "never"}
            common = [str(self.uv), "pip", "install", "--no-config", "--python", self.python, "--target", str(tmp)]
            progress("onnxruntime-gpu", 10)
            self._uv([*common, "--no-deps", f"onnxruntime-gpu=={ort_version}"], env)
            progress("nvidia", 30)
            self._uv([*common, *NVIDIA_LIBS], env)
            progress("verify", 85)
            probe = self._run([self.python, "-I", "-c", _probe_script(tmp)], capture_output=True, text=True, timeout=300, check=False)
            info = None
            if probe.returncode == 0:
                try:
                    info = json.loads(probe.stdout.strip().splitlines()[-1])
                except (ValueError, IndexError):
                    info = None
            if not info or info.get("provider") != "CUDAExecutionProvider":
                raise RuntimeFailure(
                    RuntimeErrorCode.NO_USABLE_MODEL,
                    "The GPU libraries were downloaded but CUDA could not start here (update the NVIDIA driver). Nothing was changed.",
                )
            (tmp / MARKER).write_text(json.dumps({"verified": True, "onnxruntime": info["version"]}), encoding="utf-8")
            final = pack_dir(self.home)
            old = final.with_name("gpu-pack.old")
            shutil.rmtree(old, ignore_errors=True)
            if final.exists():
                final.rename(old)
            tmp.rename(final)
            shutil.rmtree(old, ignore_errors=True)
            progress("done", 100)
            return {"installed": True, "version": info["version"], "restart_required": True}
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
            shutil.rmtree(cache, ignore_errors=True)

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
