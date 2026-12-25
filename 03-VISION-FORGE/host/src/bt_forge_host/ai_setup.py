"""AI Runtime installation for the installed app (BT-06.03.03 / BT-06.03.04).

The Windows installer stays small (desktop app, Python and this host). PyTorch (2.5 GB+ with CUDA) is installed
on demand into the user's local app data:

1. a virtual environment made from the bundled Python with the bundled `uv`,
2. PyTorch, torchvision and every package the engine needs, from the locked list shipped in the installer
   (`requirements-<variant>.txt`: exact versions + SHA-256, made by desktop/scripts/lock_ai_requirements.py from
   engine/uv.lock), installed with `--require-hashes` (CUDA build when an NVIDIA driver is present, else CPU),
3. the BIOTENSOR AI engine wheel shipped inside the installer, without resolving anything more (`--no-deps`),
   then `uv pip check` confirms nothing the engine needs is missing,
4. the pinned pretrained weights, each checked against its SHA-256.

It is built in a staging folder and switched in only after it imports and the weights check out, so a failed or
cancelled install never leaves a half-working engine. Only packages and weights are downloaded: no project data,
images or licence information is sent anywhere.

B-17: an app update ships a new engine wheel, but the installed engine stayed the old one. The venv now records
which bundled wheels it holds (`bt-engine.json`, by SHA-256: the engine version string does not change between
builds). At start-up, when the record differs from the wheels in this installer, or the installed engine files do
not match their wheel RECORD hashes, only the engine wheels are installed again, offline from the installer
(PyTorch stays). The record is removed first and written last, after the new engine imports: an interrupted
update is found and repaired at the next start. Engine work (training, export, tests) waits while it runs.
"""
from __future__ import annotations

import contextlib
import hashlib
import http.client
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import urllib.request
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

from .jobs import Job, JobFailed, Jobs
from .rpc import INVALID_PARAMS, RpcError, app_error, log

AI_SETUP_UNAVAILABLE = "BT-ENG-2401"  # this build cannot install the AI engine (development build)
AI_SETUP_BUSY = "BT-ENG-2402"
AI_SETUP_FAILED = "BT-ENG-2403"  # reason: venv / packages / engine / verify / weights / network / space
AI_SETUP_NO_SPACE = "BT-ENG-2404"
AI_SETUP_BAD_PACK = "BT-ENG-2405"  # the offline pack is incomplete, altered or for other versions (BT-06.03.09)

TORCH = ("torch==2.14.0", "torchvision==0.29.0")  # builds on the PyTorch index; the locked lists pin them exactly
TORCH_INDEX = {"cuda": "https://download.pytorch.org/whl/cu130", "cpu": "https://download.pytorch.org/whl/cpu"}
PYPI = "https://pypi.org/simple"
WEIGHTS_HOST = "https://download.pytorch.org/"
NEED_BYTES = {"cuda": 7 * 1024**3, "cpu": 2 * 1024**3}  # download + unpacked, with margin
DOWNLOAD_BYTES = {"cuda": int(2.7 * 1024**3), "cpu": 350 * 1024**2}  # about what the PyTorch step downloads
WATCH_SECONDS = 2.0
CHUNK = 1024 * 1024
WEIGHT_MAX_BYTES = 512 * 1024**2
WEIGHT_NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,120}\.pth")
PACK_MANIFEST = "offline-pack.json"
PACK_FORMAT = "bt-ai-offline-pack"
PACK_MAX_FILES = 2000
ENGINE_RECORD = "bt-engine.json"  # B-17: the bundled wheels this venv holds
AI_ENGINE_NOT_CURRENT = "BT-ENG-2406"  # B-17: the installed engine is being updated / does not match this app
# B-17: jobs that run the installed engine; the engine is not replaced under them
ENGINE_JOBS = ("ai_install", "train", "export", "predict", "predict_video", "speed", "autolabel", "workflow",
               "workflow_preview", "benchmark")

Runner = Callable[..., None]  # (cmd, job, env=...) -> None
Fetcher = Callable[[str, Path, Callable[[int], None]], None]


def nvidia_present() -> bool:
    """An NVIDIA driver is installed (nvidia-smi ships with it). The CUDA build still falls back to CPU at run time."""
    if shutil.which("nvidia-smi"):
        return True
    system32 = Path(os.environ.get("SYSTEMROOT", r"C:\Windows")) / "System32" / "nvidia-smi.exe"
    return sys.platform == "win32" and system32.is_file()


def follow_base_python(venv: Path, base_python: Path) -> bool:
    """The AI engine venv runs on the app's bundled Python. When the app is installed in another folder (per-user
    -> all users, a moved install), the venv still points at the old one: point it at the current Python when the
    version is the same. False = the venv cannot run here (the app then offers to install the AI engine again)."""
    cfg = venv / "pyvenv.cfg"
    try:
        lines = cfg.read_text(encoding="utf-8").splitlines()
    except OSError:
        return False
    values = {k.strip(): val.strip() for k, val in (line.split("=", 1) for line in lines if "=" in line)}
    want = str(base_python.parent)
    if values.get("home") == want:
        return True
    version = values.get("version_info") or values.get("version") or ""
    if version.split(".")[:2] != [str(sys.version_info.major), str(sys.version_info.minor)]:
        return False
    out = [f"home = {want}" if line.split("=", 1)[0].strip() == "home" else line for line in lines]
    try:
        tmp = cfg.with_name("pyvenv.cfg.new")
        tmp.write_text("\n".join(out) + "\n", encoding="utf-8")
        os.replace(tmp, cfg)
    except OSError:
        return False
    return True


def venv_python(venv: Path) -> Path:
    return venv / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")


def _run(cmd: Sequence[str], job: Job, env: dict[str, str] | None = None) -> None:
    """Runs one setup command; cancel kills it. Output goes to the log only (no user data in it)."""
    flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
    proc = subprocess.Popen(  # noqa: S603 (bundled uv / python with arguments we built)
        list(cmd), env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        encoding="utf-8", errors="replace", creationflags=flags)
    job.on_cancel = proc.kill
    tail: list[str] = []
    assert proc.stdout
    for line in proc.stdout:
        tail = [*tail[-20:], line.rstrip()[:300]]
    code = proc.wait()
    job.on_cancel = None
    if job.cancel.is_set():
        raise _Cancelled
    if code != 0:
        log("ai_setup_step_failed", cmd=Path(cmd[0]).name, code=code, tail=tail[-5:])
        reason = "network" if _looks_offline(tail) else "packages"
        raise JobFailed(AI_SETUP_FAILED, "a setup step failed", reason=reason)


def _looks_offline(lines: list[str]) -> bool:
    text = " ".join(lines).lower()
    return any(w in text for w in ("failed to fetch", "dns", "connection", "timed out", "network"))


def _fetch(url: str, dest: Path, progress: Callable[[int], None]) -> None:
    if not url.startswith(WEIGHTS_HOST):
        raise JobFailed(AI_SETUP_FAILED, "weights come only from the pinned host", reason="weights")
    req = urllib.request.Request(url, headers={"User-Agent": "BIOTENSOR-Vision-Forge"})  # noqa: S310 (https, fixed host)
    try:
        with urllib.request.urlopen(req, timeout=60) as res, dest.open("wb") as out:  # noqa: S310
            declared = res.headers.get("Content-Length")
            done = 0
            while chunk := res.read(CHUNK):
                done += len(chunk)
                if done > WEIGHT_MAX_BYTES:
                    raise JobFailed(AI_SETUP_FAILED, "weights file too large", reason="weights")
                out.write(chunk)
                progress(done)
            # A connection that ends early is a network failure, not a file that does not check out.
            if declared is not None and declared.isdigit() and done < int(declared):
                raise JobFailed(AI_SETUP_FAILED, "download cut off", reason="network")
    except (OSError, http.client.HTTPException) as exc:
        raise JobFailed(AI_SETUP_FAILED, "download failed", reason="network") from exc


class _Cancelled(Exception):
    pass


def _dir_bytes(folder: Path) -> int:
    total = 0
    for root, _dirs, files in os.walk(folder):
        for name in files:
            with contextlib.suppress(OSError):
                total += os.lstat(os.path.join(root, name)).st_size
    return total


class _Watch:
    """While a long step runs, moves the job's progress with the bytes landing in uv's cache."""

    def __init__(self, job: Job, folder: Path, expected: int, start: float, end: float) -> None:
        self.job, self.folder, self.expected, self.start, self.end = job, folder, expected, start, end
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, name="ai-setup-watch", daemon=True)

    def _loop(self) -> None:
        base = _dir_bytes(self.folder)
        while not self._stop.wait(WATCH_SECONDS):
            got = max(0, _dir_bytes(self.folder) - base)
            self.job.detail = {**self.job.detail, "downloaded_bytes": got}
            self.job.progress = self.start + (self.end - self.start) * min(0.99, got / self.expected)

    def __enter__(self) -> _Watch:
        self._thread.start()
        return self

    def __exit__(self, *_exc: object) -> None:
        self._stop.set()
        self._thread.join(5)


class AiSetupService:
    def __init__(self, jobs: Jobs, home: Path | None, uv: Path | None, wheels: Path | None,
                 manifest: Path | None, weights_dir: Path,
                 on_ready: Callable[[Path, Path], None],
                 runner: Runner = _run, fetcher: Fetcher = _fetch,
                 base_python: Path | None = None,
                 disk_free: Callable[[Path], int] = lambda p: shutil.disk_usage(p).free,
                 has_gpu: Callable[[], bool] = nvidia_present,
                 on_weights: Callable[[], None] = lambda: None) -> None:
        self.jobs = jobs
        self.home = home
        self.uv = uv
        self.wheels = wheels
        self.manifest = manifest
        self.weights_dir = weights_dir
        self.on_ready = on_ready
        self.runner = runner
        self.fetcher = fetcher
        self.base_python = base_python or Path(sys.executable)
        self.disk_free = disk_free
        self.has_gpu = has_gpu
        self.on_weights = on_weights
        self._lock = threading.Lock()
        self._base_ok = self._follow_base_python()
        self._engine: str | None = None  # B-17: cached engine_state(); None = not checked yet
        self._updating = False
        self._update_error: dict[str, Any] | None = None

    def _follow_base_python(self) -> bool:
        v = self.venv
        if not (v and self.configured() and (v / "bt-ready").is_file()):
            return True
        return follow_base_python(v, self.base_python)

    @property
    def venv(self) -> Path | None:
        return self.home / ".venv" if self.home else None

    def configured(self) -> bool:
        return bool(self.home and self.uv and self.uv.is_file() and self.wheels and self.wheels.is_dir()
                    and self.manifest and self.manifest.is_file())

    def installed(self) -> bool:
        v = self.venv
        return bool(v and venv_python(v).is_file() and (v / "bt-ready").is_file() and self._base_ok)

    def status(self, _params: dict[str, Any]) -> dict[str, Any]:
        engine = self.engine_state(recheck=not self._updating)
        return {"can_install": self.configured(), "installed": self.installed(),
                "installing": bool(self.jobs.running("ai_install")), "gpu": self.has_gpu(),
                "engine": engine, "engine_error": self._update_error}

    # ------------------------------------------------------------------ B-17: engine matches this app

    def _bundled(self) -> dict[str, Path]:
        """The engine wheels in this installer: {file name: path} (the shared package library, then the engine)."""
        if not self.wheels or not self.wheels.is_dir():
            return {}
        eng = sorted(self.wheels.glob("biotensor_engine-*.whl"))[-1:]
        if not eng:
            return {}
        return {p.name: p for p in [*sorted(self.wheels.glob("biotensor_package-*.whl"))[-1:], *eng]}

    def _record(self) -> dict[str, Any] | None:
        assert self.venv
        try:
            data = json.loads((self.venv / ENGINE_RECORD).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return data if isinstance(data, dict) and isinstance(data.get("wheels"), dict) else None

    def _wheel_hashes(self) -> dict[str, str]:
        return {name: _sha256(p) for name, p in self._bundled().items()}

    def _write_record(self, venv: Path, wheels: dict[str, str]) -> None:
        tmp = venv / (ENGINE_RECORD + ".tmp")
        tmp.write_text(json.dumps({"wheels": wheels}, indent=1), encoding="utf-8")
        os.replace(tmp, venv / ENGINE_RECORD)

    def engine_state(self, recheck: bool = False) -> str:
        """current / outdated (not the engine of this app) / damaged (files changed) / updating / failed /
        not_installed / not_managed (development build: the engine is not installed by this service)."""
        if not self.configured() or not self._bundled():
            return "not_managed"
        if not self.installed():
            return "not_installed"
        if self._updating:
            return "updating"
        if self._engine is not None and not recheck:
            return self._engine
        assert self.venv
        record = self._record()
        if record is None or record["wheels"] != self._wheel_hashes():
            state = "outdated"
        elif not installed_files_ok(self.venv, ("biotensor_engine", "biotensor_package")):
            state = "damaged"
        else:
            state = "current"
        if state != "current" and self._update_error is not None:
            state = "failed"
        self._engine = state
        return state

    def engine_problem(self) -> str | None:
        """For the engine users (TrainingService): None when the installed engine may be used now."""
        state = self.engine_state()
        return None if state in ("current", "not_managed", "not_installed") else state

    def update_engine(self, _params: dict[str, Any]) -> dict[str, Any]:
        """Install the engine wheels of this app again (offline, from the installer). Also started by itself at
        start-up (ensure_engine_current) and offered again after a failure."""
        if self.engine_state(recheck=True) == "not_managed" or not self.installed():
            raise app_error(AI_SETUP_UNAVAILABLE, "no installed AI engine to update")
        with self._lock:
            busy = [k for k in ENGINE_JOBS if self.jobs.running(k)] + list(self.jobs.running("ai_engine_update"))
            if busy:
                raise app_error(AI_SETUP_BUSY, "wait for the running job")
            self._update_error = None
            self._updating = True
            job = self.jobs.start("ai_engine_update", "", self._update)
        return {"job_id": job.id}

    def ensure_engine_current(self) -> str | None:
        """Start-up: start the update when the installed engine is not this app's. Returns the job id or None."""
        if self.engine_state(recheck=True) not in ("outdated", "damaged"):
            return None
        try:
            job = self.update_engine({})
        except RpcError:
            return None
        log("ai_engine_update_started", reason=self._engine)
        return job["job_id"]

    def _update(self, job: Job) -> dict[str, Any] | None:
        assert self.venv and self.uv
        env_py = venv_python(self.venv)
        env = {**os.environ, "UV_CACHE_DIR": str(self.home / ".cache") if self.home else "", "UV_NO_CONFIG": "1",
               "UV_PYTHON_DOWNLOADS": "never"}
        uv = str(self.uv)
        try:
            job.detail = {"step": "engine"}
            job.progress = 0.1
            wheels = self._bundled()
            hashes = {name: _sha256(p) for name, p in wheels.items()}
            # removed first, written last: an update cut short (power, crash) is found again at the next start
            (self.venv / ENGINE_RECORD).unlink(missing_ok=True)
            self.runner([uv, "pip", "install", "--no-config", "--python", str(env_py), "--offline", "--no-index",
                         "--no-deps", "--reinstall", *map(str, wheels.values())], job, env=env)
            job.detail, job.progress = {"step": "verify"}, 0.7
            self.runner([uv, "pip", "check", "--no-config", "--python", str(env_py)], job, env=env)
            self.runner([str(env_py), "-I", "-c", "import biotensor_engine.cli"], job, env=env)
            if not installed_files_ok(self.venv, ("biotensor_engine", "biotensor_package")):
                raise JobFailed(AI_SETUP_FAILED, "the AI engine files do not match the package", reason="engine")
            self._write_record(self.venv, hashes)
        except JobFailed as exc:
            self._update_error = exc.payload
            log("ai_engine_update_failed", reason=exc.payload.get("reason"))
            raise JobFailed(AI_SETUP_FAILED, "could not update the AI engine", reason="engine_update") from exc
        except OSError as exc:
            self._update_error = {"code": AI_SETUP_FAILED, "reason": "space"}
            log("ai_engine_update_failed", error=type(exc).__name__)
            raise JobFailed(AI_SETUP_FAILED, "could not write the AI engine", reason="space") from exc
        finally:
            self._updating = False
            self._engine = None
        log("ai_engine_updated")
        self.on_ready(env_py, self.home or self.venv.parent)
        return {"engine": self.engine_state(recheck=True)}

    def install(self, params: dict[str, Any]) -> dict[str, Any]:
        variant = params.get("variant", "auto")
        pack_arg = params.get("offline_pack")
        if variant not in ("auto", "cuda", "cpu") or set(params) - {"variant", "offline_pack"}:
            raise RpcError(INVALID_PARAMS, "variant must be auto, cuda or cpu")
        if pack_arg is not None and (not isinstance(pack_arg, str) or not pack_arg or len(pack_arg) > 1024):
            raise RpcError(INVALID_PARAMS, "offline_pack must be a folder path")
        if not self.configured():
            raise app_error(AI_SETUP_UNAVAILABLE, "this build cannot install the AI engine")
        pack = read_offline_pack(Path(pack_arg)) if pack_arg else None
        with self._lock:
            if self.jobs.running("ai_install") or self.jobs.running("train") or self.jobs.running("ai_engine_update"):
                raise app_error(AI_SETUP_BUSY, "wait for the running job")
            auto = "cuda" if self.has_gpu() else "cpu"
            kind = pack.variant if pack else (auto if variant == "auto" else variant)
            assert self.home
            self.home.mkdir(parents=True, exist_ok=True)
            if not self._requirements(kind).is_file():  # BT-06.02.33 F-3: never install unpinned packages
                raise app_error(AI_SETUP_UNAVAILABLE, "this build has no locked package list", variant=kind)
            if self.disk_free(self.home) < NEED_BYTES[kind]:
                raise app_error(AI_SETUP_NO_SPACE, "not enough free space", need_bytes=NEED_BYTES[kind])
            job = self.jobs.start("ai_install", "", lambda j: self._install(j, kind, pack))
        return {"job_id": job.id, "variant": kind, "offline": pack is not None}

    def _requirements(self, kind: str) -> Path:
        assert self.wheels
        return self.wheels / f"requirements-{kind}.txt"

    # ------------------------------------------------------------------ the install job

    def _step(self, job: Job, name: str, progress: float) -> None:
        job.detail = {"step": name, "variant": job.detail.get("variant")}
        job.progress = progress
        if job.cancel.is_set():
            raise _Cancelled

    def _install(self, job: Job, kind: str, pack: OfflinePack | None = None) -> dict[str, Any] | None:
        assert self.home and self.uv and self.wheels and self.manifest
        job.detail = {"variant": kind}
        staging = self.home / ".venv-new"
        shutil.rmtree(staging, ignore_errors=True)
        uv = str(self.uv)
        # uv's download cache lives next to the engine: its growth shows download progress, and it is removed
        # after a successful install (it would otherwise keep ~2.5 GB). A failed install keeps it for a retry.
        cache = self.home / ".cache"
        env = {**os.environ, "UV_CACHE_DIR": str(cache), "UV_NO_CONFIG": "1", "UV_PYTHON_DOWNLOADS": "never"}
        env_py = venv_python(staging)
        try:
            self._step(job, "venv", 0.02)
            self.runner([uv, "venv", "--no-config", "--python", str(self.base_python), str(staging)], job, env=env)
            if pack:  # BT-06.03.09: every file is checked again right before use (the pack may sit on a share)
                self._step(job, "pack", 0.03)
                pack.verify(lambda f: self._pack_progress(job, f))
                source = ["--offline", "--no-index", "--find-links", str(pack.wheels)]
            self._step(job, "torch", 0.05)
            # BT-06.02.33 F-3: every package (PyTorch and the engine's dependencies) comes from the locked list in
            # the installer, each file checked against its SHA-256; a changed or unlisted file is refused. Online,
            # torch (+cpu / +cu130 builds) is only on the PyTorch index and some of its dependencies only on PyPI,
            # so uv may look in both: the hashes decide what is accepted, not the index.
            online = ["--index-strategy", "unsafe-best-match", "--index-url", PYPI,
                      "--extra-index-url", TORCH_INDEX[kind]]
            with _Watch(job, cache, DOWNLOAD_BYTES[kind], 0.05, 0.75):
                self.runner([uv, "pip", "install", "--no-config", "--python", str(env_py), "--require-hashes",
                             *(source if pack else online), "-r", str(self._requirements(kind))], job, env=env)
            self._step(job, "engine", 0.75)
            wheels = sorted(self.wheels.glob("biotensor_engine-*.whl"))
            if not wheels:
                raise JobFailed(AI_SETUP_FAILED, "the engine package is missing", reason="engine")
            # The shared model-package library (07-SHARED, not on PyPI) ships next to the engine wheel. Both come
            # from the installer and add nothing: their dependencies are already installed from the locked list.
            shared = sorted(self.wheels.glob("biotensor_package-*.whl"))[-1:]
            self.runner([uv, "pip", "install", "--no-config", "--python", str(env_py), "--offline", "--no-index",
                         "--no-deps", *map(str, shared), str(wheels[-1])], job, env=env)
            self.runner([uv, "pip", "check", "--no-config", "--python", str(env_py)], job, env=env)
            self._step(job, "verify", 0.8)
            check = "import torch, torchvision, biotensor_engine.cli"
            if kind == "cuda":  # the CUDA build really was installed (it still falls back to CPU without a GPU)
                check += "; assert torch.version.cuda, 'not a CUDA build'"
            self.runner([str(env_py), "-I", "-c", check], job, env=env)
            self._step(job, "weights", 0.82)
            self._weights(job, pack)
            self._step(job, "switch", 0.99)
            self._write_record(staging, self._wheel_hashes())  # B-17: the engine wheels of this app
            (staging / "bt-ready").write_text(kind, encoding="utf-8")
            assert self.venv
            old = self.home / ".venv-old"
            shutil.rmtree(old, ignore_errors=True)
            if self.venv.exists():
                self.venv.rename(old)
            staging.rename(self.venv)
            self._base_ok = True
            self._engine, self._update_error = None, None
            shutil.rmtree(old, ignore_errors=True)
            shutil.rmtree(cache, ignore_errors=True)
        except _Cancelled:
            shutil.rmtree(staging, ignore_errors=True)
            return None
        except JobFailed:
            shutil.rmtree(staging, ignore_errors=True)
            raise
        except OSError as exc:
            shutil.rmtree(staging, ignore_errors=True)
            log("ai_setup_failed", error=type(exc).__name__)
            raise JobFailed(AI_SETUP_FAILED, "could not write the AI engine", reason="space") from exc
        self.on_ready(venv_python(self.venv), self.home)
        log("ai_setup_done", variant=kind, offline=pack is not None)
        return {"variant": kind, "offline": pack is not None}

    @staticmethod
    def _pack_progress(job: Job, fraction: float) -> None:
        job.progress = 0.03 + 0.02 * fraction
        if job.cancel.is_set():
            raise _Cancelled

    def _entries(self) -> dict[str, dict[str, Any]]:
        assert self.manifest
        try:
            entries = json.loads(self.manifest.read_text(encoding="utf-8"))["weights"]
            ok = isinstance(entries, dict) and all(
                isinstance(e, dict) and isinstance(e.get("bytes"), int) and 0 < e["bytes"] <= WEIGHT_MAX_BYTES
                and isinstance(e.get("file"), str) and WEIGHT_NAME.fullmatch(e["file"]) is not None
                and isinstance(e.get("sha256"), str) and len(e["sha256"]) == 64
                and isinstance(e.get("url"), str) for e in entries.values())
        except (OSError, ValueError, KeyError, TypeError) as exc:
            raise JobFailed(AI_SETUP_FAILED, "weights manifest unreadable", reason="weights") from exc
        if not ok:  # a file name is only ever a plain name inside the weights folder
            raise JobFailed(AI_SETUP_FAILED, "weights manifest unreadable", reason="weights")
        return entries

    def _weights(self, job: Job, pack: OfflinePack | None = None, start: float = 0.82,
                 span: float = 0.16) -> list[str]:
        """Puts every pinned weights file in place; one that is there and checks out is kept. A file is only
        switched in once its SHA-256 matches the installer's pin, so a cut or altered download never replaces
        anything. Returns the keys it had to fetch."""
        entries = self._entries()
        self.weights_dir.mkdir(parents=True, exist_ok=True)
        total = sum(int(e["bytes"]) for e in entries.values()) or 1
        done_before = 0
        fetched: list[str] = []
        for key, entry in entries.items():
            dest = self.weights_dir / Path(str(entry["file"])).name
            if dest.is_file() and _sha256(dest) == entry["sha256"]:
                done_before += int(entry["bytes"])
                continue
            part = dest.with_name(dest.name + ".part")

            def progress(n: int, base: int = done_before) -> None:
                job.progress = start + span * min(1.0, (base + n) / total)
                if job.cancel.is_set():
                    raise _Cancelled

            try:
                if pack:  # the pinned SHA-256 below is from the installer, not from the pack
                    pack.copy_weight(Path(str(entry["file"])).name, part, progress)
                else:
                    self.fetcher(str(entry["url"]), part, progress)
                if _sha256(part) != entry["sha256"]:
                    raise JobFailed(AI_SETUP_FAILED, "weights checksum mismatch", reason="weights")
                part.replace(dest)
            finally:
                part.unlink(missing_ok=True)
            done_before += int(entry["bytes"])
            fetched.append(key)
        return fetched

    # ------------------------------------------------------------------ pretrained weights (B-14)

    def _state(self, dest: Path, entry: dict[str, Any], verify: bool) -> str:
        try:
            st = dest.stat()
        except OSError:
            return "missing"
        if st.st_size != int(entry["bytes"]):
            return "wrong_size"
        if not verify:
            return "ok"
        return "ok" if _sha256(dest) == entry["sha256"] else "corrupt"

    def weights(self, params: dict[str, Any]) -> dict[str, Any]:
        """The pinned pretrained weights on this computer. `verify` also checks each file's SHA-256 (well under a
        second for the pinned files). Nothing is downloaded here."""
        verify = params.get("verify", False)
        if not isinstance(verify, bool) or set(params) - {"verify"}:
            raise RpcError(INVALID_PARAMS, "verify must be true or false")
        if not (self.manifest and self.manifest.is_file()):
            return {"can_repair": False, "reason": "no_manifest", "repairing": False, "files": []}
        try:
            entries = self._entries()
        except JobFailed:
            return {"can_repair": False, "reason": "manifest_unreadable", "repairing": False, "files": []}
        files = []
        for key, entry in entries.items():
            dest = self.weights_dir / Path(str(entry["file"])).name
            files.append({"key": key, "file": dest.name, "bytes": int(entry["bytes"]),
                          "host": str(entry["url"]).split("/")[2] if "//" in str(entry["url"]) else "",
                          "state": self._state(dest, entry, verify)})
        return {"can_repair": True, "repairing": bool(self.jobs.running("weights")), "verified": verify,
                "files": files}

    def repair_weights(self, params: dict[str, Any]) -> dict[str, Any]:
        """B-14: puts back missing or damaged pretrained weights, only when the user asks for it. The files, the
        host and the SHA-256 are the installer's pins (the same as the AI engine install); an offline pack can be
        used instead of the internet."""
        pack_arg = params.get("offline_pack")
        if set(params) - {"offline_pack"} or (pack_arg is not None and (
                not isinstance(pack_arg, str) or not pack_arg or len(pack_arg) > 1024)):
            raise RpcError(INVALID_PARAMS, "offline_pack must be a folder path")
        if not (self.manifest and self.manifest.is_file()):
            raise app_error(AI_SETUP_UNAVAILABLE, "this build has no pinned weights list", reason="no_manifest")
        pack = read_offline_pack(Path(pack_arg)) if pack_arg else None
        with self._lock:
            if self.jobs.running("weights") or self.jobs.running("ai_install") or self.jobs.running("train"):
                raise app_error(AI_SETUP_BUSY, "wait for the running job")
            try:
                entries = self._entries()
            except JobFailed as exc:
                raise app_error(AI_SETUP_FAILED, "weights manifest unreadable", reason="weights") from exc
            need = sum(int(e["bytes"]) for e in entries.values()
                       if self._state(self.weights_dir / Path(str(e["file"])).name, e, True) != "ok")
            self.weights_dir.mkdir(parents=True, exist_ok=True)
            if need and self.disk_free(self.weights_dir) < need * 2:  # the .part file and some margin
                raise app_error(AI_SETUP_NO_SPACE, "not enough free space", need_bytes=need * 2)
            job = self.jobs.start("weights", "", lambda j: self._repair(j, pack))
        return {"job_id": job.id, "bytes": need, "offline": pack is not None}

    def _repair(self, job: Job, pack: OfflinePack | None) -> dict[str, Any] | None:
        try:
            fetched = self._weights(job, pack, start=0.0, span=1.0)
        except _Cancelled:
            log("weights_repair_cancelled")
            return None
        except OSError as exc:
            log("weights_repair_failed", error=type(exc).__name__)
            raise JobFailed(AI_SETUP_FAILED, "could not write the weights", reason="space") from exc
        log("weights_repaired", files=len(fetched), offline=pack is not None)
        self.on_weights()
        return {"fetched": fetched, "offline": pack is not None}

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        return {"ai.status": self.status, "ai.install": self.install, "ai.weights": self.weights,
                "ai.repairWeights": self.repair_weights, "ai.updateEngine": self.update_engine}


def _site_packages(venv: Path) -> Path | None:
    win = venv / "Lib" / "site-packages"
    if win.is_dir():
        return win
    found = sorted(venv.glob("lib/python*/site-packages"))
    return found[0] if found else None


def installed_files_ok(venv: Path, packages: Sequence[str]) -> bool:
    """B-17: every file of these installed packages matches the SHA-256 in its wheel RECORD (pure Python files,
    a few hundred: fast). A missing package, a missing or changed file = False. Byte-code (.pyc) and files outside
    site-packages (scripts) are not in RECORD with a hash or not checked."""
    import base64
    import csv

    site = _site_packages(venv)
    if site is None:
        return False
    for name in packages:
        infos = sorted(site.glob(f"{name}-*.dist-info"))
        if len(infos) != 1:
            return False
        try:
            rows = list(csv.reader((infos[0] / "RECORD").read_text(encoding="utf-8").splitlines()))
        except OSError:
            return False
        checked = 0
        for row in rows:
            if len(row) < 2 or not row[1].startswith("sha256=") or row[0].startswith(".."):
                continue
            f = site / row[0]
            try:
                digest = base64.urlsafe_b64encode(hashlib.sha256(f.read_bytes()).digest()).rstrip(b"=").decode()
            except OSError:
                return False
            if digest != row[1][len("sha256="):]:
                return False
            checked += 1
        if checked == 0:
            return False
    return True


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(CHUNK):
            h.update(chunk)
    return h.hexdigest()


class OfflinePack:
    """An AI Engine offline pack (BT-06.03.09): a folder with `offline-pack.json`, `wheels/` and `weights/`.

    Made by `desktop/scripts/make_ai_offline_pack.py` on a machine with internet, copied to the offline machine.
    The manifest lists every file with its SHA-256 and the PyTorch pins it was made for. Packages are installed
    with uv in offline mode from `wheels/` only; weights are still checked against the SHA-256 pinned in the
    installer. The manifest itself is not signed (see BT-06.03 docs): it protects against a damaged or partly
    copied pack, not against someone who can replace the whole pack.
    """

    def __init__(self, root: Path, variant: str, files: dict[str, str]) -> None:
        self.root, self.variant, self.files = root, variant, files

    @property
    def wheels(self) -> Path:
        return self.root / "wheels"

    def verify(self, progress: Callable[[float], None]) -> None:
        total = len(self.files) or 1
        for i, (rel, sha) in enumerate(sorted(self.files.items())):
            path = self.root / rel
            if not path.is_file() or path.is_symlink():
                raise JobFailed(AI_SETUP_BAD_PACK, "a file of the offline pack is missing", file=rel)
            if _sha256(path) != sha:
                raise JobFailed(AI_SETUP_BAD_PACK, "a file of the offline pack is damaged", file=rel)
            progress((i + 1) / total)
        listed = {p for p in self.files if p.startswith("wheels/")}
        extra = sorted(f"wheels/{p.name}" for p in self.wheels.iterdir() if f"wheels/{p.name}" not in listed)
        if extra:  # uv would see these in --find-links
            raise JobFailed(AI_SETUP_BAD_PACK, "the offline pack has files it does not list", file=extra[0])

    def copy_weight(self, name: str, dest: Path, progress: Callable[[int], None]) -> None:
        src = self.root / "weights" / name
        if f"weights/{name}" not in self.files or not src.is_file():
            raise JobFailed(AI_SETUP_BAD_PACK, "the offline pack has no pretrained weights file", file=name)
        with src.open("rb") as f, dest.open("wb") as out:
            done = 0
            while chunk := f.read(CHUNK):
                done += len(chunk)
                out.write(chunk)
                progress(done)


def read_offline_pack(root: Path) -> OfflinePack:
    """Reads and checks the manifest of an offline pack (cheap checks; the hashes are checked in the job)."""
    def bad(msg: str) -> RpcError:
        return app_error(AI_SETUP_BAD_PACK, msg)

    if not root.is_absolute() or not root.is_dir():
        raise bad("the offline pack folder was not found")
    try:
        data = json.loads((root / PACK_MANIFEST).read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise bad("offline-pack.json is missing or unreadable") from exc
    if not isinstance(data, dict) or data.get("format") != PACK_FORMAT or data.get("version") != 1:
        raise bad("not a BIOTENSOR AI offline pack")
    variant = data.get("variant")
    if variant not in ("cuda", "cpu"):
        raise bad("unknown variant")
    if data.get("torch") != list(TORCH):
        raise bad("the offline pack is for another version of the AI engine")
    if data.get("platform") != _platform_tag():
        raise bad("the offline pack is for another platform")
    files = data.get("files")
    if not isinstance(files, dict) or not files or len(files) > PACK_MAX_FILES:
        raise bad("the offline pack lists no files")
    for rel, sha in files.items():
        parts = rel.split("/") if isinstance(rel, str) else []
        if (len(parts) != 2 or parts[0] not in ("wheels", "weights") or parts[1] in ("", ".", "..")
                or "\\" in rel or ":" in rel or not isinstance(sha, str) or len(sha) != 64
                or any(c not in "0123456789abcdef" for c in sha)):
            raise bad("the offline pack manifest has an invalid entry")
    if not any(r.startswith("wheels/torch-") for r in files):
        raise bad("the offline pack has no PyTorch package")
    return OfflinePack(root, variant, files)


def _platform_tag() -> str:
    import platform

    machine = platform.machine().lower()
    arch = "x64" if machine in ("amd64", "x86_64") else machine
    system = {"win32": "windows", "darwin": "macos"}.get(sys.platform, sys.platform)
    return f"{system}-{arch}-cp{sys.version_info.major}{sys.version_info.minor}"
