"""Smoke tests for the DEV TOOL export playground (not a product UI)."""

from __future__ import annotations

import json
import socket
import sys
import threading
import urllib.error
import urllib.request
from collections.abc import Iterator
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parents[1] / "devtools"))
import export_playground  # noqa: E402


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


@pytest.fixture(scope="module")
def base() -> Iterator[str]:
    port, ready, stop = free_port(), threading.Event(), threading.Event()
    t = threading.Thread(target=export_playground.serve, args=(port, ready, stop), daemon=True)
    t.start()
    ready.wait(10)
    yield f"http://127.0.0.1:{port}"
    stop.set()
    t.join(10)


def call(url: str, body: dict[str, object] | None = None, headers: dict[str, str] | None = None) -> tuple[int, dict]:
    data = json.dumps(body).encode() if body is not None else None
    hdrs = {"Content-Type": "application/json"} if body is not None else {}
    hdrs.update(headers or {})
    req = urllib.request.Request(url, data=data, headers=hdrs, method="POST" if body is not None else "GET")
    try:
        with urllib.request.urlopen(req, timeout=120) as r:  # noqa: S310 - local test server
            raw = r.read()
            status = r.status
    except urllib.error.HTTPError as e:
        raw, status = e.read(), e.code
    try:
        return status, json.loads(raw)
    except json.JSONDecodeError:
        return status, {"html": raw.decode("utf-8")}


def test_page_is_labelled_dev_tool(base: str) -> None:
    status, body = call(base + "/")
    assert status == 200 and "DEV TOOL" in body["html"]


@pytest.mark.parametrize("task", ["classification", "detection", "instance-segmentation"])
def test_export_infer_and_damage(base: str, task: str) -> None:
    status, exp = call(base + "/api/export", {"task": task})
    assert status == 200 and exp["ok"] and exp["report"]["status"] == "passed"
    assert set(exp["files"]) == {"model.safetensors", "native.json", "export_report.json"}
    _, inf = call(base + "/api/infer", {"name": exp["name"]})
    assert inf["ok"] and inf["task"] == task
    _, dmg = call(base + "/api/damage", {"name": exp["name"]})
    assert dmg["refused"] and dmg["code"] == "BT-ENG-4019"


def test_rejects_bad_requests(base: str) -> None:
    assert call(base + "/api/export", {"task": "../x"})[1]["ok"] is False
    assert call(base + "/api/infer", {"name": "../../etc"})[1]["code"] == "UNKNOWN"
    assert call(base + "/api/export", {"task": "classification"}, {"Host": "evil.example"})[0] == 403
    req = urllib.request.Request(
        base + "/api/export",
        data=b"task=classification",
        method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(req, timeout=10)  # noqa: S310
    assert e.value.code == 415
