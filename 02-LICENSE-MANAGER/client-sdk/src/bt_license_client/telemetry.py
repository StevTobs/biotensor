"""Opt-in telemetry for Vision Forge / Runtime (BT-06.01.14). OFF until the user turns it on.

    t = Telemetry(settings_dir, base_url, product="vision-forge", app_version="1.0.0")
    t.opted_in            # False on a new installation
    t.set_opt_in(True)    # only after the user ticks the box in Settings (consent text: docs/TELEMETRY.md)
    t.track("export", "onnx")
    t.flush()             # send the counted events; safe offline (kept for the next try, capped)

Only event names and values from EVENTS can be counted (mirrors the server list), so no image, file name, path,
class name or typed text can be sent. Turning it off deletes the random install id and anything not yet sent.
"""
from __future__ import annotations

import json
import os
import platform
import re
import uuid
from pathlib import Path
from typing import Any

import httpx

EVENTS: dict[str, tuple[str, ...]] = {
    "app_started": ("",),
    "project_created": ("",),
    "dataset_imported": ("1-99", "100-999", "1000-9999", "10000+"),
    "annotation_session": ("",),
    "auto_label_used": ("",),
    "training_started": ("detection", "classification", "segmentation"),
    "training_finished": ("ok", "failed", "cancelled"),
    "export": ("onnx", "openvino", "tensorrt", "btpkg"),
    "runtime_started": ("",),
    "inference_session": ("cpu", "gpu"),
    "update_check": ("",),
    "error": ("code",),
}
_ERROR_CODE = re.compile(r"^BT-[A-Z]{2,5}-[0-9]{4}$")
MAX_PENDING = 50  # distinct (event, value) pairs kept while offline; more are dropped, never grow without bound
FILE = "telemetry.json"


def dataset_bucket(images: int) -> str:
    """Size bucket for dataset_imported: the exact number is not sent."""
    return "1-99" if images < 100 else "100-999" if images < 1000 else "1000-9999" if images < 10000 else "10000+"


class Telemetry:
    def __init__(self, settings_dir: Path, base_url: str, *, product: str, app_version: str,
                 http: httpx.Client | None = None, timeout: float = 5.0):
        self.path = Path(settings_dir) / FILE
        self.base_url = base_url.rstrip("/")
        self.product, self.app_version = product, app_version
        self.http = http or httpx.Client(base_url=self.base_url, timeout=timeout)
        self.os = "windows" if platform.system() == "Windows" else "linux"

    # ------------------------------------------------------------ state

    def _load(self) -> dict[str, Any]:
        try:
            return json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    def _save(self, state: dict[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(state), encoding="utf-8")
        os.replace(tmp, self.path)

    @property
    def opted_in(self) -> bool:
        return self._load().get("opt_in") is True

    def set_opt_in(self, on: bool) -> None:
        if on:
            state = self._load()
            state.update(opt_in=True, install_id=state.get("install_id") or str(uuid.uuid4()), pending={})
            self._save(state)
        else:  # forget everything: a later opt-in starts as a new, unlinked installation
            self._save({"opt_in": False})

    # ------------------------------------------------------------ events

    def track(self, event: str, value: str = "", count: int = 1) -> None:
        """No-op unless opted in. Raises ValueError for an event or value not in EVENTS (a programming error)."""
        allowed = EVENTS.get(event)
        if allowed is None:
            raise ValueError(f"unknown telemetry event {event!r}")
        if (event == "error" and not _ERROR_CODE.match(value)) or (event != "error" and value not in allowed):
            raise ValueError(f"value {value!r} is not allowed for {event}")
        state = self._load()
        if state.get("opt_in") is not True:
            return
        pending: dict[str, int] = state.setdefault("pending", {})
        key = f"{event}|{value}"
        if key not in pending and len(pending) >= MAX_PENDING:
            return
        pending[key] = min(pending.get(key, 0) + max(1, int(count)), 10000)
        self._save(state)

    def flush(self) -> bool:
        """Send pending counts. True when sent (or nothing to send); False when offline / refused (kept for later)."""
        state = self._load()
        if state.get("opt_in") is not True or not state.get("pending"):
            return True
        events = []
        for key, count in state["pending"].items():
            name, value = key.split("|", 1)
            events.append({"name": name, "count": count, **({"value": value} if value else {})})
        body = {"schema_version": 1, "install_id": state["install_id"], "product": self.product,
                "app_version": self.app_version, "os": self.os, "events": events}
        try:
            r = self.http.post("/v1/telemetry", json=body)
        except httpx.TransportError:
            return False
        if r.status_code == 202:
            latest = self._load()  # the user may have opted out while the request was in flight
            if latest.get("opt_in") is True:
                latest["pending"] = {}
                self._save(latest)
            return True
        if 400 <= r.status_code < 500 and r.status_code != 429:
            state["pending"] = {}  # the server will never accept this batch: do not retry forever
            self._save(state)
        return False
