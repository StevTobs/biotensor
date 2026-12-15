"""Vision Runtime Pro REST API (RUNTIME_ARCHITECTURE §4, BT-05.01.19).

- Listens on 127.0.0.1 by default. Any other address needs an API key (``Authorization: Bearer <key>``);
  the key is compared in constant time and never logged.
- Needs the ``runtime.api.enabled`` entitlement; streams also need ``runtime.automation.enabled``.
- ``POST /v1/models`` loads only ``.btpkg`` files inside the configured models folder (no arbitrary paths).
- Pictures: raw body (image/jpeg, image/png …) or multipart field ``file``; at most ``max_body`` bytes.
"""

from __future__ import annotations

import hmac
import json
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse

from biotensor_runtime import __version__
from biotensor_runtime.errors import RuntimeErrorCode, RuntimeFailure
from biotensor_runtime.pipeline import open_picture
from biotensor_runtime.service import ModelService
from biotensor_runtime.sources import ResultWriter, frames

MAX_BODY = 20 * 1024 * 1024
MAX_STREAMS = 16


class StreamManager:
    """Pro automation: sources that run in the background and append results to a local JSON Lines file."""

    def __init__(self, service: ModelService, out_dir: Path) -> None:
        self.service, self.out_dir = service, Path(out_dir)
        self.streams: dict[str, dict[str, Any]] = {}

    def start(self, model_id: str, source: str, every: int = 1) -> dict[str, Any]:
        self.service.get(model_id)
        if sum(1 for s in self.streams.values() if s["state"] == "running") >= MAX_STREAMS:
            raise RuntimeFailure(RuntimeErrorCode.LIMIT_REACHED, f"At most {MAX_STREAMS} streams run at once.", 429)
        sid = uuid.uuid4().hex[:12]
        self.out_dir.mkdir(parents=True, exist_ok=True)
        out = self.out_dir / f"{sid}.jsonl"
        st: dict[str, Any] = {
            "stream_id": sid,
            "model_id": model_id,
            "state": "running",
            "frames": 0,
            "errors": 0,
            "output": out.name,
            "started_at": time.time(),
            "error": None,
        }
        stop = threading.Event()
        st["_stop"] = stop

        def run() -> None:
            try:
                with out.open("w", encoding="utf-8") as fh:
                    w = ResultWriter(fh)
                    for fr in frames(source, every=every, stop=stop.is_set, sleep=lambda s: stop.wait(s)):
                        if fr.image is None:
                            st["errors"] += 1
                            continue
                        w.write(fr.name, self.service.infer(model_id, fr.image, masks=False))
                        st["frames"] += 1
                st["state"] = "stopped" if stop.is_set() else "finished"
            except RuntimeFailure as e:
                st.update(state="failed", error={"code": e.code, "message": e.message})
            except Exception as e:  # noqa: BLE001 - reported on GET /v1/streams
                st.update(state="failed", error={"code": RuntimeErrorCode.SOURCE_UNAVAILABLE.value, "message": type(e).__name__})

        st["_thread"] = threading.Thread(target=run, name=f"stream-{sid}", daemon=True)
        self.streams[sid] = st
        st["_thread"].start()
        return self.public(st)

    def stop(self, sid: str) -> dict[str, Any]:
        st = self.streams.get(sid)
        if st is None:
            raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, f"Stream '{sid}' does not exist.", 404)
        st["_stop"].set()
        st["_thread"].join(timeout=10)
        return self.public(st)

    def stop_all(self) -> None:
        for sid in list(self.streams):
            self.stop(sid)

    @staticmethod
    def public(st: dict[str, Any]) -> dict[str, Any]:
        return {k: v for k, v in st.items() if not k.startswith("_")}


def create_app(service: ModelService, *, models_dir: Path, data_dir: Path, api_key: str | None = None, max_body: int = MAX_BODY) -> FastAPI:
    lic = service.licensing
    lic.require("runtime.api.enabled")
    streams = StreamManager(service, Path(data_dir) / "streams")
    models_root = Path(models_dir).resolve()
    app = FastAPI(title="BIOTENSOR Vision Runtime", version=__version__, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.streams = streams

    @app.exception_handler(RuntimeFailure)
    async def _failure(_req: Request, e: RuntimeFailure) -> JSONResponse:
        return JSONResponse({"error": {"code": e.code, "message": e.message}}, status_code=e.http_status)

    @app.middleware("http")
    async def _auth(request: Request, call_next: Any) -> Any:
        if api_key:
            got = request.headers.get("authorization", "")
            token = got[7:] if got.lower().startswith("bearer ") else ""
            if not hmac.compare_digest(token.encode(), api_key.encode()):
                return JSONResponse(
                    {"error": {"code": "BT-RUN-0401", "message": "API key missing or wrong."}},
                    status_code=401,
                    headers={"WWW-Authenticate": "Bearer"},
                )
        return await call_next(request)

    @app.get("/v1/health")
    def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "version": __version__,
            "edition": lic.edition(),
            "models": [m.model_id for m in service.models.values()],
            "license": lic.summary(),
        }

    @app.get("/v1/models")
    def list_models() -> dict[str, Any]:
        return {"models": [m.info() for m in service.models.values()]}

    @app.post("/v1/models")
    async def load_model(request: Request) -> dict[str, Any]:
        try:
            body = json.loads(await request.body() or b"{}")
            name = str(body["path"])
        except (ValueError, KeyError, TypeError):
            raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, 'Send {"path": "<file>.btpkg"}.') from None
        target = (models_root / name).resolve()
        if not target.is_relative_to(models_root) or target.suffix.lower() != ".btpkg":
            raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, "Only .btpkg files inside the models folder can be loaded.", 403)
        model = service.load(target, model_id=body.get("model_id"), prefer=body.get("prefer"))
        return model.info()

    @app.delete("/v1/models/{model_id}")
    def unload_model(model_id: str) -> dict[str, Any]:
        for st in list(streams.streams.values()):
            if st["model_id"] == model_id and st["state"] == "running":
                streams.stop(st["stream_id"])
        service.unload(model_id)
        return {"unloaded": model_id}

    @app.post("/v1/infer/{model_id}")
    async def infer(model_id: str, request: Request, threshold: float | None = None, masks: bool = True) -> dict[str, Any]:
        service.get(model_id)
        if threshold is not None and not 0 <= threshold <= 1:
            raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, "threshold must be between 0 and 1.")
        declared = request.headers.get("content-length")
        if declared and declared.isdigit() and int(declared) > max_body:
            raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, f"The picture is larger than {max_body // 1048576} MB.", 413)
        data = bytearray()
        async for chunk in request.stream():
            data += chunk
            if len(data) > max_body:
                raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, f"The picture is larger than {max_body // 1048576} MB.", 413)
        ctype = request.headers.get("content-type", "")
        if ctype.startswith("multipart/form-data"):
            data = bytearray(_multipart_file(bytes(data), ctype))
        if not data:
            raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, "Send the picture as the request body.")
        im = open_picture(bytes(data)).convert("RGB")
        return service.infer(model_id, im, threshold=threshold, masks=masks)

    @app.get("/v1/streams")
    def list_streams() -> dict[str, Any]:
        return {"streams": [streams.public(s) for s in streams.streams.values()]}

    @app.post("/v1/streams")
    async def start_stream(request: Request) -> dict[str, Any]:
        lic.require("runtime.automation.enabled")
        try:
            body = json.loads(await request.body() or b"{}")
            model_id, source = str(body["model_id"]), str(body["source"])
            every = int(body.get("every", 1))
        except (ValueError, KeyError, TypeError):
            raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, 'Send {"model_id": "...", "source": "..."}.') from None
        return streams.start(model_id, source, every)

    @app.delete("/v1/streams/{stream_id}")
    def stop_stream(stream_id: str) -> dict[str, Any]:
        return streams.stop(stream_id)

    @app.exception_handler(HTTPException)
    async def _http(_req: Request, e: HTTPException) -> JSONResponse:
        return JSONResponse({"error": {"code": "BT-RUN-0306", "message": str(e.detail)}}, status_code=e.status_code)

    return app


def _multipart_file(body: bytes, ctype: str) -> bytes:
    """The first file part of a multipart/form-data body (stdlib only)."""
    from email.parser import BytesParser
    from email.policy import HTTP

    msg = BytesParser(policy=HTTP).parsebytes(b"Content-Type: " + ctype.encode("latin-1") + b"\r\n\r\n" + body)
    for part in msg.iter_parts():
        if part.get_filename() is not None or part.get_param("name", header="content-disposition") == "file":
            return part.get_payload(decode=True) or b""
    raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, "The multipart request has no 'file' field.")
