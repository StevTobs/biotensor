"""B-14 with the real download code (`_fetch`, urllib) against a local HTTP server on 127.0.0.1 standing in for the
pinned host: success, a connection cut in the middle, a corrupted file, an HTTP error, cancel, a good file already
there, and a URL that is not on the pinned host. Nothing leaves the machine; files are sample data."""
from __future__ import annotations

import hashlib
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from bt_forge_host import ai_setup
from bt_forge_host.ai_setup import AI_SETUP_FAILED, AiSetupService
from bt_forge_host.jobs import Jobs

GOOD = bytes(range(256)) * 4096  # 1 MiB of sample bytes
SLOW = b"s" * (6 * 1024 * 1024)


class Server:
    def __init__(self) -> None:
        self.hits: dict[str, int] = {}
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_: Any) -> None:
                pass

            def do_GET(self) -> None:
                outer.hits[self.path] = outer.hits.get(self.path, 0) + 1
                if self.path == "/missing-1.pth":
                    self.send_error(404)
                    return
                body = {"/good-1.pth": GOOD, "/cut-1.pth": GOOD, "/bad-1.pth": b"x" * len(GOOD),
                        "/slow-1.pth": SLOW}[self.path]
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                if self.path == "/cut-1.pth":  # the connection drops half way
                    self.wfile.write(body[: len(body) // 2])
                    self.wfile.flush()
                    self.close_connection = True
                    return
                if self.path == "/slow-1.pth":
                    for i in range(0, len(body), 256 * 1024):
                        try:
                            self.wfile.write(body[i:i + 256 * 1024])
                            self.wfile.flush()
                        except OSError:
                            return  # the client went away (cancel)
                        time.sleep(0.05)
                    return
                self.wfile.write(body)

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}/"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def stop(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


@pytest.fixture
def server(monkeypatch: pytest.MonkeyPatch) -> Any:
    s = Server()
    monkeypatch.setattr(ai_setup, "WEIGHTS_HOST", s.base)  # the local server stands in for the pinned host
    yield s
    s.stop()


def service(tmp: Path, base: str, name: str, body: bytes, url_name: str | None = None) -> tuple[AiSetupService, Jobs]:
    manifest = tmp / "weights.json"
    manifest.write_text(json.dumps({"weights": {"m": {
        "file": name, "url": base + (url_name or name), "bytes": len(body),
        "sha256": hashlib.sha256(body).hexdigest()}}}), encoding="utf-8")
    jobs = Jobs()
    svc = AiSetupService(jobs, None, None, None, manifest, tmp / "weights", on_ready=lambda p, d: None,
                         disk_free=lambda _p: 10 * 1024**3)
    return svc, jobs


def wait(jobs: Jobs, job_id: str, timeout: float = 30) -> dict[str, Any]:
    end = time.time() + timeout
    while time.time() < end:
        info = jobs.get({"id": job_id})
        if info["status"] != "running":
            return info
        time.sleep(0.02)
    raise AssertionError("job did not finish")


def files(tmp: Path) -> list[str]:
    d = tmp / "weights"
    return sorted(p.name for p in d.iterdir()) if d.is_dir() else []


def test_download_success_is_checked_and_put_in_place(tmp_path: Path, server: Server) -> None:
    svc, jobs = service(tmp_path, server.base, "good-1.pth", GOOD)
    info = wait(jobs, svc.repair_weights({})["job_id"])
    assert info["status"] == "completed", info
    assert (tmp_path / "weights" / "good-1.pth").read_bytes() == GOOD
    assert files(tmp_path) == ["good-1.pth"]
    assert svc.weights({"verify": True})["files"][0]["state"] == "ok"


def test_a_good_file_already_there_is_not_downloaded_again(tmp_path: Path, server: Server) -> None:
    svc, jobs = service(tmp_path, server.base, "good-1.pth", GOOD)
    (tmp_path / "weights").mkdir()
    (tmp_path / "weights" / "good-1.pth").write_bytes(GOOD)
    started = svc.repair_weights({})
    assert started["bytes"] == 0
    assert wait(jobs, started["job_id"])["result"]["fetched"] == []
    assert server.hits == {}  # no request at all


def test_a_connection_cut_half_way_is_a_network_failure_and_leaves_nothing(tmp_path: Path, server: Server) -> None:
    svc, jobs = service(tmp_path, server.base, "cut-1.pth", GOOD)
    info = wait(jobs, svc.repair_weights({})["job_id"])
    assert info["status"] == "failed"
    assert info["error"]["code"] == AI_SETUP_FAILED, info["error"]
    assert info["error"]["reason"] == "network", info["error"]  # the user is told to check the connection
    assert files(tmp_path) == []  # no partial file
    assert svc.weights({})["files"][0]["state"] == "missing"


def test_a_corrupted_download_never_replaces_the_file_there(tmp_path: Path, server: Server) -> None:
    svc, jobs = service(tmp_path, server.base, "bad-1.pth", GOOD)  # the server sends other bytes
    (tmp_path / "weights").mkdir()
    damaged = b"d" * len(GOOD)
    (tmp_path / "weights" / "bad-1.pth").write_bytes(damaged)
    info = wait(jobs, svc.repair_weights({})["job_id"])
    assert info["status"] == "failed" and info["error"]["reason"] == "weights"
    assert (tmp_path / "weights" / "bad-1.pth").read_bytes() == damaged
    assert files(tmp_path) == ["bad-1.pth"]


def test_an_http_error_is_a_network_failure(tmp_path: Path, server: Server) -> None:
    svc, jobs = service(tmp_path, server.base, "missing-1.pth", GOOD)
    info = wait(jobs, svc.repair_weights({})["job_id"])
    assert info["status"] == "failed" and info["error"]["reason"] == "network"
    assert files(tmp_path) == []


def test_cancel_in_the_middle_stops_and_cleans_up(tmp_path: Path, server: Server) -> None:
    svc, jobs = service(tmp_path, server.base, "slow-1.pth", SLOW)
    job_id = svc.repair_weights({})["job_id"]
    end = time.time() + 10
    while jobs.get({"id": job_id})["progress"] <= 0 and time.time() < end:
        time.sleep(0.02)
    assert 0 < jobs.get({"id": job_id})["progress"] < 1
    jobs.cancel({"id": job_id})
    info = wait(jobs, job_id)
    assert info["status"] == "cancelled", info
    assert files(tmp_path) == []
    assert svc.weights({})["files"][0]["state"] == "missing"


def test_a_url_off_the_pinned_host_is_refused_without_a_request(tmp_path: Path, server: Server) -> None:
    svc, jobs = service(tmp_path, "http://127.0.0.1:9/", "good-1.pth", GOOD)  # not the pinned host
    info = wait(jobs, svc.repair_weights({})["job_id"])
    assert info["status"] == "failed" and info["error"]["reason"] == "weights"
    assert server.hits == {} and files(tmp_path) == []
