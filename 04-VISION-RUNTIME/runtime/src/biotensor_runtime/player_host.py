"""Runtime Player host: the Python side of the Vision Runtime desktop app (BT-05, Runtime Player).

JSON-RPC 2.0 over stdio, one message per line (same transport as the Vision Forge engine host,
TECH_STACK §2.2): no network port, so no other program on the computer can drive it. The desktop app starts it,
sends requests on stdin and reads responses and notifications on stdout. Logs go to stderr as JSON lines and
never contain passwords, licence tokens or camera addresses (an RTSP URL can hold a password).

Paths come only from the desktop app's own file dialogs (the main process), never from the page itself.
Everything runs on this computer: pictures, video frames, results and models never leave it. The only network
use is the licence (sign in / activate / refresh) and, if the user asks for it, downloading the GPU pack.

Methods
  hello · license.status | refresh | sign_in | activate | deactivate
  model.open | close | info · infer.image · stream.start | stop · session.export | clear · result.save_image
  camera.list · gpu.status | install | remove
Notifications (no id): stream.frame, stream.status, gpu.progress
"""

from __future__ import annotations

import argparse
import base64
import csv
import io
import json
import os
import sys
import threading
import time
import traceback
from collections import deque
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

PREVIEW_MAX_SIDE = 1280  # frames sent to the screen are scaled down; results stay in original pixels
SESSION_MAX = 100_000  # results kept for export (oldest dropped first)
MIN_THRESHOLD = 0.05  # detections are decoded down to this score so the slider can work without re-running
SOURCE_KINDS = ("image", "folder", "video", "webcam", "rtsp")


def _log(level: str, event: str, **extra: Any) -> None:
    sys.stderr.write(json.dumps({"ts": datetime.now(UTC).isoformat(), "level": level, "event": event, **extra}) + "\n")
    sys.stderr.flush()


class RpcError(Exception):
    def __init__(self, code: str, message: str, rpc_code: int = -32000) -> None:
        super().__init__(message)
        self.code, self.message, self.rpc_code = code, message, rpc_code


class Host:
    def __init__(
        self,
        *,
        config_path: Path | None,
        data_dir: Path,
        uv: Path | None = None,
        gpu_home: Path | None = None,
        out: Any = None,
        licensing: Any = None,
    ) -> None:
        from biotensor_runtime import __version__, gpu_pack
        from biotensor_runtime.licensing import Licensing, RuntimeConfig

        self.version = __version__
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.gpu_home = gpu_home
        self.gpu_active = gpu_pack.activate(gpu_home)  # before onnxruntime is imported
        import onnxruntime as ort

        self.ort = ort
        if self.gpu_active and hasattr(ort, "preload_dlls"):
            try:
                ort.preload_dlls()
            except Exception:  # noqa: BLE001 - the CPU still works; model.open reports a GPU that will not start
                _log("warn", "gpu_preload_failed")
        self.config = RuntimeConfig.load(config_path) if config_path else RuntimeConfig()
        self.licensing = licensing or Licensing(self.config, self.data_dir)
        self.gpu = gpu_pack.GpuPackInstaller(gpu_home, uv=uv) if gpu_home else None
        self.out = out or sys.stdout
        self._write_lock = threading.Lock()
        self.model: Any = None
        self.device = "auto"
        self.session: deque[dict[str, Any]] = deque(maxlen=SESSION_MAX)
        self.last_frame: tuple[Any, dict[str, Any]] | None = None
        self._stream: dict[str, Any] | None = None
        self._stream_seq = 0
        self._model_lock = threading.RLock()

    # ------------------------------------------------------------------ transport

    def send(self, msg: dict[str, Any]) -> None:
        line = json.dumps({"jsonrpc": "2.0", **msg}, ensure_ascii=False)
        with self._write_lock:
            self.out.write(line + "\n")
            self.out.flush()

    def notify(self, method: str, params: dict[str, Any]) -> None:
        self.send({"method": method, "params": params})

    def handle(self, line: str) -> None:
        try:
            req = json.loads(line)
        except ValueError:
            self.send({"id": None, "error": {"code": -32700, "message": "parse error"}})
            return
        rid, method, params = req.get("id"), req.get("method"), req.get("params") or {}
        fn = self.METHODS.get(method) if isinstance(method, str) else None
        if fn is None or not isinstance(params, dict):
            self.send({"id": rid, "error": {"code": -32601, "message": "unknown method"}})
            return
        # long calls run on their own thread so stream.stop / license.status stay responsive
        if method in self.THREADED:
            threading.Thread(target=self._call, args=(rid, method, fn, params), daemon=True).start()
        else:
            self._call(rid, method, fn, params)

    def _call(self, rid: Any, method: str, fn: Any, params: dict[str, Any]) -> None:
        from biotensor_runtime.errors import RuntimeFailure

        try:
            result = fn(self, params)
            self.send({"id": rid, "result": result})
        except RpcError as e:
            self.send({"id": rid, "error": {"code": e.rpc_code, "message": e.message, "data": {"code": e.code, "message": e.message}}})
        except RuntimeFailure as e:
            self.send({"id": rid, "error": {"code": -32000, "message": e.message, "data": {"code": e.code, "message": e.message}}})
        except Exception as e:  # noqa: BLE001 - every request gets an answer
            from bt_license_client.client import LicenseError, NetworkError

            if isinstance(e, NetworkError):
                data = {"code": "BT-RUN-0401", "message": "The licence server could not be reached. Check the internet connection."}
            elif isinstance(e, LicenseError):
                data = {"code": e.code, "message": e.message[:300]}
            else:
                _log("error", "unexpected", method=method, error=type(e).__name__, trace=traceback.format_exc(limit=3)[-800:])
                data = {"code": "BT-RUN-0399", "message": "Something went wrong in the Runtime. Details are in the log."}
            self.send({"id": rid, "error": {"code": -32000, "message": data["message"], "data": data}})

    def serve(self, stdin: Any = None) -> None:
        stdin = stdin or sys.stdin
        self.notify("ready", {"version": self.version})
        for line in stdin:
            if line.strip():
                self.handle(line)
        self.stop_stream()
        with self._model_lock:
            if self.model is not None:
                self.model.close()

    # ------------------------------------------------------------------ general

    def hello(self, _p: dict[str, Any]) -> dict[str, Any]:
        providers = self.ort.get_available_providers()
        return {
            "version": self.version,
            "onnxruntime": self.ort.__version__,
            "gpu_build": "CUDAExecutionProvider" in providers,
            "gpu_pack_active": self.gpu_active,
            "licence": self._licence(),
            "model": self.model.info() if self.model else None,
        }

    def _licence(self) -> dict[str, Any]:
        s = self.licensing.summary()
        return {
            "edition": s["edition"],
            "configured": s["licensing_configured"],
            "state": s.get("state", "not_activated"),
            "expires_at": s.get("expires_at"),
            "free_requires_activation": s.get("free_requires_activation", False),
            "entitlements": s["entitlements"],
        }

    # ------------------------------------------------------------------ licence (Runtime Pro)

    def _client(self) -> Any:
        if self.licensing.client is None:
            raise RpcError("BT-RUN-0306", "Licensing is not configured in this copy of the Runtime.")
        return self.licensing.client

    def license_status(self, _p: dict[str, Any]) -> dict[str, Any]:
        return self._licence()

    def license_refresh(self, _p: dict[str, Any]) -> dict[str, Any]:
        self._client().check_now()
        return self._licence()

    def license_sign_in(self, p: dict[str, Any]) -> dict[str, Any]:
        email, password = _text(p, "email", 320), _text(p, "password", 1024)
        client = self._client()
        client.sign_in(email, password)
        rows = [lic for lic in client.licenses() if lic.get("product") == "vision-runtime"]
        keep = ("license_id", "edition", "term", "status", "expires_at", "seats", "seats_used", "organization")
        return {"licenses": [{k: lic.get(k) for k in keep if k in lic} for lic in rows]}

    def license_activate(self, p: dict[str, Any]) -> dict[str, Any]:
        self._client().activate(_text(p, "license_id", 100), (p.get("label") or None) and _text(p, "label", 100))
        return self._licence()

    def license_deactivate(self, _p: dict[str, Any]) -> dict[str, Any]:
        self._client().deactivate()
        return self._licence()

    # ------------------------------------------------------------------ model

    def model_open(self, p: dict[str, Any]) -> dict[str, Any]:
        from biotensor_runtime.service import ModelService

        path = _path(p, "path", must_exist=True)
        device = p.get("device", "auto")
        if device not in ("auto", "cpu", "gpu"):
            raise RpcError("BT-RUN-0306", "Device must be auto, cpu or gpu.")
        self.stop_stream()
        with self._model_lock:
            if self.model is not None:
                self.model.close()
                self.model = None
            svc = ModelService(self.licensing, self.config, device)
            model = svc.load(path)
            self.model, self.device = model, device
            self.session.clear()
            self.last_frame = None
            info = model.info()
            out = model.manifest["output"]
            info.update(
                device=device,
                default_threshold=float(out.get("score_threshold", 0.5)),
                class_colors={c["name"]: c.get("color") for c in model.manifest["classes"] if c.get("color")},
                package=path.name,
            )
            _log("info", "model_open", task=info["task"], backend=info["backend"])
            return info

    def model_close(self, _p: dict[str, Any]) -> dict[str, Any]:
        self.stop_stream()
        with self._model_lock:
            if self.model is not None:
                self.model.close()
                self.model = None
        self.session.clear()
        self.last_frame = None
        return {"closed": True}

    def _need_model(self) -> Any:
        if self.model is None:
            raise RpcError("BT-RUN-0304", "Open a model first.")
        return self.model

    def _infer(self, im: Any, name: str) -> dict[str, Any]:
        model = self._need_model()
        with self._model_lock:
            r = model.infer(im, threshold=MIN_THRESHOLD)
        entry = {"image_name": name, "time": datetime.now(UTC).isoformat(), **r}
        self.session.append(entry)
        self.last_frame = (im, entry)
        return entry

    def infer_image(self, p: dict[str, Any]) -> dict[str, Any]:
        from biotensor_runtime.pipeline import open_picture

        path = _path(p, "path", must_exist=True)
        im = open_picture(path).convert("RGB")
        entry = self._infer(im, path.name)
        return {"frame": _preview(im), "result": entry}

    # ------------------------------------------------------------------ streams (folder, video, webcam, RTSP)

    def stream_start(self, p: dict[str, Any]) -> dict[str, Any]:
        self._need_model()
        kind = p.get("kind")
        if kind not in SOURCE_KINDS or kind == "image":
            raise RpcError("BT-RUN-0306", "Unknown source.")
        if kind in ("folder", "video"):
            source = str(_path(p, "path", must_exist=True))
        elif kind == "webcam":
            index = p.get("index", 0)
            if not isinstance(index, int) or not 0 <= index <= 15:
                raise RpcError("BT-RUN-0306", "Camera number must be 0 to 15.")
            source = str(index)
        else:
            url = _text(p, "url", 2048)
            if not url.lower().startswith(("rtsp://", "rtsps://", "http://", "https://")):
                raise RpcError("BT-RUN-0306", "The camera address must start with rtsp://, rtsps://, http:// or https://.")
            source = url
        every = p.get("every", 1)
        every = every if isinstance(every, int) and 1 <= every <= 1000 else 1
        self.stop_stream()
        self._stream_seq += 1
        sid = f"s{self._stream_seq}"
        stop = threading.Event()
        t = threading.Thread(target=self._run_stream, args=(sid, kind, source, every, stop), daemon=True)
        self._stream = {"id": sid, "stop": stop, "thread": t}
        t.start()
        return {"stream_id": sid}

    def _run_stream(self, sid: str, kind: str, source: str, every: int, stop: threading.Event) -> None:
        from biotensor_runtime.errors import RuntimeFailure
        from biotensor_runtime.sources import frames

        label = {"webcam": "camera", "rtsp": "stream"}.get(kind, kind)  # never the URL
        backoff = {"i": 0}

        def sleep(seconds: float) -> None:
            self.notify("stream.status", {"stream_id": sid, "state": "reconnecting", "retry_in_s": seconds})
            backoff["i"] += 1
            stop.wait(seconds)

        self.notify("stream.status", {"stream_id": sid, "state": "running"})
        n, t_prev, fps = 0, time.perf_counter(), 0.0
        try:
            for fr in frames(source, every=every, sleep=sleep, stop=stop.is_set):
                if stop.is_set():
                    break
                if fr.image is None:
                    self.notify("stream.status", {"stream_id": sid, "state": "skipped", "name": fr.name, "code": "BT-RUN-0302"})
                    continue
                if backoff["i"]:
                    backoff["i"] = 0
                    self.notify("stream.status", {"stream_id": sid, "state": "running"})
                entry = self._infer(fr.image, fr.name if kind in ("folder", "video") else f"{label}#{fr.index + 1}")
                now = time.perf_counter()
                fps = 0.8 * fps + 0.2 * (1.0 / max(now - t_prev, 1e-6)) if n else 0.0
                t_prev, n = now, n + 1
                self.notify(
                    "stream.frame", {"stream_id": sid, "frame": _preview(fr.image), "result": entry, "fps": round(fps, 1), "count": n}
                )
            state = "stopped" if stop.is_set() else "ended"
            self.notify("stream.status", {"stream_id": sid, "state": state, "count": n})
        except RuntimeFailure as e:
            self.notify("stream.status", {"stream_id": sid, "state": "error", "code": e.code, "message": e.message, "count": n})
        except Exception as e:  # noqa: BLE001
            _log("error", "stream_failed", error=type(e).__name__)
            self.notify(
                "stream.status",
                {"stream_id": sid, "state": "error", "code": "BT-RUN-0399", "message": "The source stopped unexpectedly.", "count": n},
            )

    def stop_stream(self) -> None:
        st = self._stream
        if st is not None:
            st["stop"].set()
            if st["thread"] is not threading.current_thread():
                st["thread"].join(timeout=10)
            self._stream = None

    def stream_stop(self, _p: dict[str, Any]) -> dict[str, Any]:
        self.stop_stream()
        return {"stopped": True}

    def camera_list(self, _p: dict[str, Any]) -> dict[str, Any]:
        """USB cameras 0..4 that open (OpenCV cannot list names)."""
        from biotensor_runtime.sources import _cv2

        cv2 = _cv2()
        found = []
        backend = cv2.CAP_DSHOW if sys.platform == "win32" else cv2.CAP_ANY
        for i in range(5):
            cap = cv2.VideoCapture(i, backend)
            try:
                if cap.isOpened():
                    found.append(i)
            finally:
                cap.release()
        return {"cameras": found}

    # ------------------------------------------------------------------ results

    def _filtered(self, threshold: float) -> list[dict[str, Any]]:
        out = []
        for e in list(self.session):
            out.append({**e, "results": [r for r in e["results"] if r["score"] >= threshold]})
        return out

    def session_export(self, p: dict[str, Any]) -> dict[str, Any]:
        from biotensor_runtime.sources import CSV_FIELDS

        path = _path(p, "path", must_exist=False)
        fmt = p.get("format")
        if fmt not in ("csv", "json"):
            raise RpcError("BT-RUN-0306", "Format must be csv or json.")
        threshold = _threshold(p)
        rows = self._filtered(threshold)
        if not rows:
            raise RpcError("BT-RUN-0306", "There are no results to export yet.")
        tmp = path.with_name(path.name + ".part")
        try:
            with open(tmp, "w", encoding="utf-8", newline="") as fh:
                if fmt == "csv":
                    w = csv.DictWriter(fh, CSV_FIELDS, extrasaction="ignore")
                    w.writeheader()
                    for e in rows:
                        for r in e["results"]:
                            box = r.get("box") or [None] * 4
                            w.writerow(
                                {
                                    "image": e["image_name"],
                                    "class_id": r["class_id"],
                                    "class_name": r["class_name"],
                                    "score": r["score"],
                                    "x": box[0],
                                    "y": box[1],
                                    "w": box[2],
                                    "h": box[3],
                                    "mask_area": r.get("mask_area"),
                                }
                            )
                else:
                    m = self.model.info() if self.model else {}
                    doc = {
                        "format": "biotensor-runtime-results",
                        "format_version": 1,
                        "runtime_version": self.version,
                        "model": {k: m.get(k) for k in ("name", "version", "task", "classes")},
                        "threshold": threshold,
                        "exported_at": datetime.now(UTC).isoformat(),
                        "items": [{**e, "results": [{k: v for k, v in r.items() if k != "mask_rle"} for r in e["results"]]} for e in rows],
                    }
                    json.dump(doc, fh, ensure_ascii=False, indent=1)
            os.replace(tmp, path)
        except OSError:
            Path(tmp).unlink(missing_ok=True)
            raise RpcError("BT-RUN-0307", "The file could not be written there. Choose another folder.") from None
        return {"items": len(rows), "results": sum(len(e["results"]) for e in rows), "file": path.name}

    def session_clear(self, _p: dict[str, Any]) -> dict[str, Any]:
        self.session.clear()
        return {"cleared": True}

    def result_save_image(self, p: dict[str, Any]) -> dict[str, Any]:
        from biotensor_runtime.sources import annotate

        path = _path(p, "path", must_exist=False)
        if self.last_frame is None:
            raise RpcError("BT-RUN-0306", "There is no result on screen to save.")
        im, entry = self.last_frame
        threshold = _threshold(p)
        colors = {c["id"]: c["color"] for c in self.model.manifest["classes"] if c.get("color")} if self.model else {}
        shown = {**entry, "results": [r for r in entry["results"] if r["score"] >= threshold]}
        fmt = "PNG" if path.suffix.lower() == ".png" else "JPEG"
        tmp = path.with_name(path.name + ".part")
        try:
            annotate(im, shown, colors).save(tmp, fmt, **({"quality": 92} if fmt == "JPEG" else {}))
            os.replace(tmp, path)
        except OSError:
            Path(tmp).unlink(missing_ok=True)
            raise RpcError("BT-RUN-0307", "The picture could not be saved there. Choose another folder.") from None
        return {"file": path.name}

    # ------------------------------------------------------------------ GPU pack

    def gpu_status(self, _p: dict[str, Any]) -> dict[str, Any]:
        st = self.gpu.status() if self.gpu else {"nvidia_driver": False, "installed": False, "version": None, "can_install": False}
        return {**st, "active": self.gpu_active, "providers": self.ort.get_available_providers()}

    def gpu_install(self, _p: dict[str, Any]) -> dict[str, Any]:
        if self.gpu is None:
            raise RpcError("BT-RUN-0306", "This copy of the Runtime cannot install the GPU pack.")
        version = self.ort.__version__.split("+")[0]
        return self.gpu.install(version, lambda stage, pct: self.notify("gpu.progress", {"stage": stage, "percent": pct}))

    def gpu_remove(self, _p: dict[str, Any]) -> dict[str, Any]:
        if self.gpu is None:
            raise RpcError("BT-RUN-0306", "This copy of the Runtime has no GPU pack.")
        return self.gpu.remove()

    METHODS: dict[str, Any] = {}
    THREADED = {
        "model.open",
        "infer.image",
        "license.sign_in",
        "license.activate",
        "license.refresh",
        "license.deactivate",
        "gpu.install",
        "camera.list",
        "session.export",
        "result.save_image",
    }


Host.METHODS = {
    "hello": Host.hello,
    "license.status": Host.license_status,
    "license.refresh": Host.license_refresh,
    "license.sign_in": Host.license_sign_in,
    "license.activate": Host.license_activate,
    "license.deactivate": Host.license_deactivate,
    "model.open": Host.model_open,
    "model.close": Host.model_close,
    "infer.image": Host.infer_image,
    "stream.start": Host.stream_start,
    "stream.stop": Host.stream_stop,
    "camera.list": Host.camera_list,
    "session.export": Host.session_export,
    "session.clear": Host.session_clear,
    "result.save_image": Host.result_save_image,
    "gpu.status": Host.gpu_status,
    "gpu.install": Host.gpu_install,
    "gpu.remove": Host.gpu_remove,
}


# ---------------------------------------------------------------------- helpers


def _text(p: dict[str, Any], key: str, limit: int) -> str:
    v = p.get(key)
    if not isinstance(v, str) or not v.strip() or len(v) > limit:
        raise RpcError("BT-RUN-0306", f"'{key}' is missing or too long.")
    return v.strip() if key != "password" else v


def _path(p: dict[str, Any], key: str, *, must_exist: bool) -> Path:
    v = p.get(key)
    if not isinstance(v, str) or not v or len(v) > 4096 or "\x00" in v:
        raise RpcError("BT-RUN-0306", "A file is missing.")
    path = Path(v)
    if not path.is_absolute():
        raise RpcError("BT-RUN-0306", "A full path is needed.")
    if must_exist and not path.exists():
        raise RpcError("BT-RUN-0303", f"'{path.name}' was not found.")
    if not must_exist and not path.parent.is_dir():
        raise RpcError("BT-RUN-0307", "That folder does not exist.")
    return path


def _threshold(p: dict[str, Any]) -> float:
    t = p.get("threshold", 0.5)
    if not isinstance(t, int | float) or not 0 <= t <= 1:
        raise RpcError("BT-RUN-0306", "Threshold must be between 0 and 1.")
    return max(float(t), MIN_THRESHOLD)


def _preview(im: Any) -> dict[str, Any]:
    w, h = im.width, im.height
    scale = min(1.0, PREVIEW_MAX_SIDE / max(w, h))
    small = im if scale >= 1 else im.resize((max(1, round(w * scale)), max(1, round(h * scale))))
    buf = io.BytesIO()
    small.convert("RGB").save(buf, "JPEG", quality=85)
    return {"w": w, "h": h, "jpeg": base64.b64encode(buf.getvalue()).decode()}


def main(argv: list[str] | None = None) -> int:
    from biotensor_runtime.cli import default_data_dir

    ap = argparse.ArgumentParser(prog="biotensor-runtime-player-host")
    ap.add_argument("--config", type=Path)
    ap.add_argument("--data-dir", type=Path, default=default_data_dir())
    ap.add_argument("--uv", type=Path, help="bundled uv executable (GPU pack install)")
    ap.add_argument("--gpu-home", type=Path, help="folder that holds the GPU pack")
    args = ap.parse_args(argv)
    # stdout carries the protocol only; make sure it is UTF-8 and line based on Windows too
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")  # type: ignore[union-attr]
    sys.stdin.reconfigure(encoding="utf-8")  # type: ignore[union-attr]
    try:
        host = Host(config_path=args.config, data_dir=args.data_dir, uv=args.uv, gpu_home=args.gpu_home)
    except Exception as e:  # noqa: BLE001
        _log("error", "start_failed", error=type(e).__name__)
        return 1
    _log("info", "start", version=host.version, gpu_pack=host.gpu_active)
    host.serve()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
