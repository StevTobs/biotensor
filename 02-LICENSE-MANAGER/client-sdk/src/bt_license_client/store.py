"""Local secure storage for the device key, the current lease and the clock high-water mark.

Windows: data is encrypted with DPAPI (CryptProtectData, current user), so copying the file to another
account or computer does not reveal the device private key. Other systems: a file readable only by the
owner (0600). The lease itself is signed, so tampering with it is detected regardless of storage.
"""
from __future__ import annotations

import json
import os
import stat
import sys
import tempfile
from pathlib import Path
from typing import Any

_ENTROPY = b"BIOTENSOR-License-Store-v1"


class StoreError(RuntimeError):
    pass


def _dpapi(data: bytes, protect: bool) -> bytes:  # pragma: no cover - exercised on Windows CI only
    import ctypes
    from ctypes import wintypes

    class Blob(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

    def to_blob(b: bytes) -> Blob:
        buf = ctypes.create_string_buffer(b, len(b))
        return Blob(len(b), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))

    crypt32, kernel32 = ctypes.windll.crypt32, ctypes.windll.kernel32
    src, ent, out = to_blob(data), to_blob(_ENTROPY), Blob()
    flags = 0x1  # CRYPTPROTECT_UI_FORBIDDEN
    fn = crypt32.CryptProtectData if protect else crypt32.CryptUnprotectData
    # CryptProtectData(in, description, entropy, reserved, prompt, flags, out); Unprotect has the same shape
    ok = fn(ctypes.byref(src), None, ctypes.byref(ent), None, None, flags, ctypes.byref(out))
    if not ok:
        raise StoreError("DPAPI operation failed (store created by another user or computer?)")
    try:
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        kernel32.LocalFree(out.pbData)


class SecureStore:
    """A small JSON document kept in one file, written atomically."""

    def __init__(self, path: Path, use_dpapi: bool | None = None):
        self.path = Path(path)
        self.use_dpapi = sys.platform == "win32" if use_dpapi is None else use_dpapi

    def load(self) -> dict[str, Any]:
        if not self.path.exists():
            return {}
        raw = self.path.read_bytes()
        try:
            if self.use_dpapi:
                raw = _dpapi(raw, protect=False)
            data = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as exc:
            raise StoreError("licence store is damaged; activate again") from exc
        if not isinstance(data, dict):
            raise StoreError("licence store is damaged; activate again")
        return data

    def save(self, data: dict[str, Any]) -> None:
        raw = json.dumps(data, separators=(",", ":")).encode("utf-8")
        if self.use_dpapi:
            raw = _dpapi(raw, protect=True)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix=".bt-license-")
        try:
            os.chmod(tmp, stat.S_IRUSR | stat.S_IWUSR)
            with os.fdopen(fd, "wb") as fh:
                fh.write(raw)
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp, self.path)
        except BaseException:
            Path(tmp).unlink(missing_ok=True)
            raise

    def update(self, **values: Any) -> dict[str, Any]:
        data = self.load()
        for k, v in values.items():
            if v is None:
                data.pop(k, None)
            else:
                data[k] = v
        self.save(data)
        return data


class MemoryStore(SecureStore):
    """For tests and for tools that must not write to disk."""

    def __init__(self) -> None:
        self._data: dict[str, Any] = {}

    def load(self) -> dict[str, Any]:
        return json.loads(json.dumps(self._data))

    def save(self, data: dict[str, Any]) -> None:
        self._data = json.loads(json.dumps(data))
