"""DEV TOOL ONLY — not the Vision Forge UI (that is BT-04, Electron + React).

A local page to try the BT-05.01.01 native export with the SYNTHETIC test models:
export, reload + inference, and a damaged-file check. Listens on 127.0.0.1 only and
writes into a temporary folder that is deleted when the server stops.

usage (from 03-VISION-FORGE/engine):  .venv\\Scripts\\python.exe devtools\\export_playground.py [--port 8765]
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

ENGINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE))
sys.path.insert(0, str(ENGINE / "tests"))

import torch  # noqa: E402
from fixtures.architectures import CASES, CLASSES, INPUT, make_registry, save_checkpoint, train_synthetic  # noqa: E402

from biotensor_engine.errors import EngineError  # noqa: E402
from biotensor_engine.export import ExportRequest, export_native, load_native, make_reference_inputs, postprocess  # noqa: E402

MAX_BODY = 4096
PAGE = (Path(__file__).parent / "export_playground.html").read_text(encoding="utf-8")


class Playground:
    """State of one server run. Artifact names are generated here, never taken from the browser."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.registry = make_registry()
        self.counter = 0
        self.lock = threading.Lock()
        self.artifacts: dict[str, str] = {}  # name -> task

    def export(self, task: str) -> dict[str, Any]:
        if task not in CASES:
            return {"ok": False, "code": "BAD_TASK", "message": "Unknown task."}
        with self.lock:
            self.counter += 1
            name = f"{task}-v{self.counter}"
        arch, config = CASES[task]
        ckpt = save_checkpoint(train_synthetic(task, seed=self.counter), self.root / f"{name}.checkpoint.pt")
        try:
            result = export_native(
                ExportRequest(ckpt, self.root, name, "pytorch", task, arch, config, INPUT, CLASSES), self.registry
            )
        except EngineError as e:
            return {"ok": False, "code": e.code.value, "message": e.message, "report": e.report}
        self.artifacts[name] = task
        files = {p.name: p.stat().st_size for p in sorted(result.artifact_dir.iterdir())}
        return {"ok": True, "name": name, "files": files, "report": result.report}

    def infer(self, name: str) -> dict[str, Any]:
        task = self.artifacts.get(name)
        if task is None:
            return {"ok": False, "code": "UNKNOWN", "message": "No such export in this session."}
        try:
            native = load_native(self.root / name, self.registry)
        except EngineError as e:
            return {"ok": False, "code": e.code.value, "message": e.message}
        x = make_reference_inputs(INPUT, 1, seed=int(torch.randint(0, 10_000, (1,))))
        with torch.inference_mode():
            out = native.model(x)
        post = postprocess(task, out, 0.25)
        names = {c["id"]: c["name"] for c in CLASSES}
        if task == "classification":
            probs = post["probabilities"][0].tolist()
            return {
                "ok": True,
                "task": task,
                "predictions": [{"class": names[i], "score": round(p, 4)} for i, p in enumerate(probs)],
            }
        det = post["images"][0]
        items = []
        for k in range(det["labels"].numel()):
            item = {
                "class": names[int(det["labels"][k])],
                "score": round(float(det["scores"][k]), 4),
                "box_cxcywh": [round(v, 4) for v in det["boxes"][k].tolist()],
            }
            if "masks" in det:
                item["mask_pixels"] = int(det["masks"][k].sum())
                item["mask_shape"] = list(det["masks"][k].shape)
            items.append(item)
        return {"ok": True, "task": task, "predictions": items}

    def damage(self, name: str) -> dict[str, Any]:
        """Flip one byte of the weights, then try to load: the loader must refuse."""
        if name not in self.artifacts:
            return {"ok": False, "code": "UNKNOWN", "message": "No such export in this session."}
        w = self.root / name / "model.safetensors"
        data = bytearray(w.read_bytes())
        data[-1] ^= 0x01
        w.write_bytes(bytes(data))
        try:
            load_native(self.root / name, self.registry)
        except EngineError as e:
            return {"ok": True, "refused": True, "code": e.code.value, "message": e.message}
        return {"ok": True, "refused": False, "message": "Damaged file was loaded (unexpected)."}


def make_handler(app: Playground, port: int) -> type[BaseHTTPRequestHandler]:
    allowed_hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # keep the console quiet
            return

        def _send(self, status: int, body: bytes, ctype: str) -> None:
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header(
                "Content-Security-Policy", "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"
            )
            self.end_headers()
            self.wfile.write(body)

        def _json(self, status: int, data: dict[str, Any]) -> None:
            self._send(status, json.dumps(data, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

        def _host_ok(self) -> bool:  # blocks DNS-rebinding pages from reaching the server
            return self.headers.get("Host", "") in allowed_hosts

        def do_GET(self) -> None:
            if not self._host_ok():
                return self._json(403, {"ok": False, "message": "Forbidden host."})
            if self.path == "/":
                return self._send(200, PAGE.encode("utf-8"), "text/html; charset=utf-8")
            if self.path == "/api/artifacts":
                return self._json(200, {"ok": True, "artifacts": app.artifacts})
            self._json(404, {"ok": False, "message": "Not found."})

        def do_POST(self) -> None:
            if not self._host_ok():
                return self._json(403, {"ok": False, "message": "Forbidden host."})
            # JSON only: a cross-site form cannot send it without a CORS preflight, which is never granted
            if not self.headers.get("Content-Type", "").startswith("application/json"):
                return self._json(415, {"ok": False, "message": "JSON required."})
            length = int(self.headers.get("Content-Length") or 0)
            if length > MAX_BODY:
                return self._json(413, {"ok": False, "message": "Request too large."})
            try:
                body = json.loads(self.rfile.read(length) or b"{}")
            except json.JSONDecodeError:
                return self._json(400, {"ok": False, "message": "Invalid JSON."})
            if not isinstance(body, dict):
                return self._json(400, {"ok": False, "message": "Invalid JSON."})
            routes = {"/api/export": ("task", app.export), "/api/infer": ("name", app.infer), "/api/damage": ("name", app.damage)}
            if self.path not in routes:
                return self._json(404, {"ok": False, "message": "Not found."})
            key, fn = routes[self.path]
            value = body.get(key)
            if not isinstance(value, str):
                return self._json(400, {"ok": False, "message": f"'{key}' is required."})
            self._json(200, fn(value))

    return Handler


def serve(port: int, ready: threading.Event | None = None, stop: threading.Event | None = None) -> None:
    root = Path(tempfile.mkdtemp(prefix="bt-export-playground-"))
    server = ThreadingHTTPServer(("127.0.0.1", port), make_handler(Playground(root), port))
    try:
        if ready is not None:
            ready.set()
        if stop is None:
            print(f"BIOTENSOR export playground (DEV TOOL): http://127.0.0.1:{port}/   Ctrl+C to stop")
            server.serve_forever()
        else:
            server.timeout = 0.2
            while not stop.is_set():
                server.handle_request()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", type=int, default=8765)
    serve(parser.parse_args().port)
