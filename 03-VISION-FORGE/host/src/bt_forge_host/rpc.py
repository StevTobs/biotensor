"""JSON-RPC 2.0 over stdio, one message per line (00-MASTER/architecture/AI_ENGINE_ARCHITECTURE.md).

stdout carries protocol messages only; logs go to stderr as JSON lines. Request parameters are never logged
(they can contain a password).
"""
from __future__ import annotations

import json
import os
import sys
import time
import traceback
from collections.abc import Callable
from typing import IO, Any

PROTOCOL_VERSION = 1
MAX_LINE_BYTES = 1024 * 1024

PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603
APP_ERROR = -32000  # data.code carries the BT-LIC-xxxx / BT-ENG-xxxx code


class RpcError(Exception):
    def __init__(self, code: int, message: str, data: dict[str, Any] | None = None):
        super().__init__(message)
        self.code, self.message, self.data = code, message, data


def app_error(bt_code: str, message: str, **extra: Any) -> RpcError:
    return RpcError(APP_ERROR, message, {"code": bt_code, **extra})


def log(event: str, **fields: Any) -> None:
    record = {"ts": round(time.time(), 3), "event": event, **fields}
    sys.stderr.write(json.dumps(record, ensure_ascii=False) + "\n")
    sys.stderr.flush()


Handler = Callable[[dict[str, Any]], Any]


class Server:
    def __init__(self, handlers: dict[str, Handler], out: IO[str]):
        self.handlers, self.out = handlers, out

    def _send(self, msg: dict[str, Any]) -> None:
        self.out.write(json.dumps(msg, ensure_ascii=False, separators=(",", ":")) + "\n")
        self.out.flush()

    def _error(self, req_id: Any, err: RpcError) -> dict[str, Any]:
        body: dict[str, Any] = {"code": err.code, "message": err.message}
        if err.data is not None:
            body["data"] = err.data
        return {"jsonrpc": "2.0", "id": req_id, "error": body}

    def handle_line(self, line: str) -> dict[str, Any] | None:
        """Returns the response for one input line (None for notifications)."""
        if len(line.encode("utf-8")) > MAX_LINE_BYTES:
            return self._error(None, RpcError(INVALID_REQUEST, "message too large"))
        try:
            msg = json.loads(line)
        except ValueError:
            return self._error(None, RpcError(PARSE_ERROR, "parse error"))
        if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or not isinstance(msg.get("method"), str):
            return self._error(msg.get("id") if isinstance(msg, dict) else None,
                               RpcError(INVALID_REQUEST, "invalid request"))
        req_id = msg.get("id")
        if req_id is not None and (isinstance(req_id, bool) or not isinstance(req_id, int | str)):
            return self._error(None, RpcError(INVALID_REQUEST, "id must be a string or an integer"))
        method = msg["method"]
        params = msg.get("params", {})
        if not isinstance(params, dict):
            return self._error(req_id, RpcError(INVALID_PARAMS, "params must be an object"))
        handler = self.handlers.get(method)
        started = time.monotonic()
        try:
            if handler is None:
                raise RpcError(METHOD_NOT_FOUND, f"unknown method {method}")
            result = handler(params)
            response: dict[str, Any] = {"jsonrpc": "2.0", "id": req_id, "result": result}
            log("rpc", method=method, ok=True, ms=round((time.monotonic() - started) * 1000))
        except RpcError as err:
            log("rpc", method=method, ok=False, error=(err.data or {}).get("code", err.code),
                ms=round((time.monotonic() - started) * 1000))
            response = self._error(req_id, err)
        except Exception as exc:  # noqa: BLE001 - a bug must not kill the engine or leak details to the UI
            # where: file name, line and function of the last frames only (no message: it may hold paths or data)
            where = [f"{os.path.basename(f.filename)}:{f.lineno}:{f.name}"
                     for f in traceback.extract_tb(exc.__traceback__)[-8:]]
            log("rpc_crash", method=method, error=type(exc).__name__, where=where)
            response = self._error(req_id, app_error("BT-ENG-9000", "internal engine error"))
        return None if req_id is None else response

    def serve(self, inp: IO[str]) -> None:
        for line in inp:
            line = line.strip()
            if not line:
                continue
            response = self.handle_line(line)
            if response is not None:
                self._send(response)
