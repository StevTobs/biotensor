"""B-06: close a Project and open it again while another program has one of its files open.

On Windows a file that another program has open (antivirus, backup and sync tools do this for a moment after a
file is written) cannot be deleted or replaced until that program closes it. Before B-06 this made project.open
fail with BT-ENG-9000 (PermissionError from the licence store), a closed Project come back as "open in another
window" (its project.lock could not be deleted) and a crashed program's lock open the Project read-only.
A real second process holds the file in these tests.
"""
from __future__ import annotations

import io
import json
import os
import platform
import subprocess
import sys
from pathlib import Path

import pytest
from bt_license_client import StoreBusyError

from bt_forge_host import project_lock
from bt_forge_host.config import HostConfig
from bt_forge_host.license_service import STORE_BUSY, LicenseService
from bt_forge_host.project_lock import LOCK_NAME
from bt_forge_host.project_service import IN_USE, ProjectService
from bt_forge_host.rpc import RpcError, Server

from .test_project_open import make
from .test_project_service import service

windows = pytest.mark.skipif(sys.platform != "win32", reason="Windows file sharing rules")

HOLD = "import sys, time\nf = open(sys.argv[1], 'rb')\nprint('open', flush=True)\ntime.sleep(float(sys.argv[2]))"


def hold(path: Path, seconds: float) -> subprocess.Popen[str]:
    """A plain open for reading: it does not let others delete or replace the file meanwhile."""
    p = subprocess.Popen([sys.executable, "-c", HOLD, str(path), str(seconds)],  # noqa: S603 (fixed test code)
                         stdout=subprocess.PIPE, text=True)
    assert p.stdout is not None and p.stdout.readline().strip() == "open"
    return p


class BusyClient:
    def status(self):
        raise StoreBusyError(13, "licence file is in use by another program or cannot be accessed", "license.dat")


def test_licence_file_in_use_is_a_clear_error_not_an_engine_crash(tmp_path):
    licence = LicenseService(HostConfig("e2e", "http://127.0.0.1:9", {}), BusyClient)
    with pytest.raises(RpcError) as e:
        licence.current_status()
    assert e.value.data["code"] == STORE_BUSY == "BT-ENG-1005"
    folder = make(tmp_path)
    with pytest.raises(RpcError) as e:
        ProjectService("0.0.9", licence.current_status).open({"path": str(folder)})
    assert e.value.data["code"] == STORE_BUSY
    assert not (folder / LOCK_NAME).exists()  # nothing was taken


def test_engine_crash_log_says_where_without_details(capsys):
    def broken(_params):
        raise PermissionError(13, "Permission denied", r"C:\Users\someone\secret\license.dat")

    out = io.StringIO()
    Server({"x.broken": broken}, out).serve(io.StringIO(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "x.broken"})
                                                       + "\n"))
    assert json.loads(out.getvalue())["error"]["data"]["code"] == "BT-ENG-9000"
    crash = next(json.loads(line) for line in capsys.readouterr().err.splitlines() if "rpc_crash" in line)
    assert crash["error"] == "PermissionError"
    assert crash["where"][-1].startswith("test_reopen_busy.py:") and crash["where"][-1].endswith(":broken")
    assert "secret" not in json.dumps(crash) and "someone" not in json.dumps(crash)


@windows
def test_close_waits_out_a_short_hold_on_the_lock(tmp_path):
    folder = make(tmp_path)
    svc = service()
    svc.open({"path": str(folder)})
    p = hold(folder / LOCK_NAME, 0.5)
    svc.close({})
    p.wait()
    assert not (folder / LOCK_NAME).exists()
    out = svc.open({"path": str(folder)})
    assert out["read_only"] is False


@windows
def test_lock_held_longer_than_the_bound(tmp_path, monkeypatch):
    monkeypatch.setattr(project_lock, "BUSY_RETRY_SECONDS", 0.3)
    folder = make(tmp_path)
    svc = service()
    svc.open({"path": str(folder)})
    p = hold(folder / LOCK_NAME, 3)
    svc.close({})  # bounded: gives up on deleting the lock, the close itself goes through
    assert (folder / LOCK_NAME).exists()
    with pytest.raises(RpcError) as e:
        svc.open({"path": str(folder)})  # still held: a clear "busy", not "open in another window"
    assert e.value.data["code"] == IN_USE and e.value.data["reason"] == "file_busy"
    p.wait()
    out = svc.open({"path": str(folder)})  # free again: this program's own old lock is taken over
    assert out["read_only"] is False
    assert json.loads((folder / LOCK_NAME).read_text("utf-8"))["pid"] == os.getpid()


@windows
def test_lock_of_a_crashed_program_held_open_for_a_moment_still_opens_for_editing(tmp_path):
    folder = make(tmp_path)
    ended = subprocess.Popen([sys.executable, "-c", "pass"])
    ended.wait()
    (folder / LOCK_NAME).write_text(json.dumps({"pid": ended.pid, "host": platform.node() or "unknown",
                                                "opened_at": "2026-12-13T00:00:00+00:00"}))
    p = hold(folder / LOCK_NAME, 0.5)
    out = service().open({"path": str(folder)})
    p.wait()
    assert out["read_only"] is False and out["read_only_reason"] is None


def test_own_old_lock_left_behind_is_taken_over(tmp_path):
    folder = make(tmp_path)
    (folder / LOCK_NAME).write_text(json.dumps({"pid": os.getpid(), "host": platform.node() or "unknown",
                                                "opened_at": "2026-12-13T00:00:00+00:00"}))
    out = service().open({"path": str(folder)})  # no lock of this program holds it: left by an earlier close
    assert out["read_only"] is False


def test_lock_held_by_another_service_in_this_program_is_still_respected(tmp_path):
    folder = make(tmp_path)
    one, two = service(), service()
    one.open({"path": str(folder)})
    with pytest.raises(RpcError) as e:
        two.open({"path": str(folder)})
    assert e.value.data["code"] == IN_USE
    one.close({})
    assert two.open({"path": str(folder)})["read_only"] is False
