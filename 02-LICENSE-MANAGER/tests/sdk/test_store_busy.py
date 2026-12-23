"""SecureStore when another program has the licence file open (Windows sharing rules), B-06 in Vision Forge.

A real second process holds the file, like antivirus, backup or sync tools do. A short hold is waited out; a hold
longer than BUSY_RETRY_SECONDS ends with StoreBusyError and the file keeps its previous content.
"""
from __future__ import annotations

import subprocess
import sys
import time
from pathlib import Path

import pytest

from bt_license_client import SecureStore, StoreBusyError
from bt_license_client import store as store_module

windows = pytest.mark.skipif(sys.platform != "win32", reason="Windows file sharing rules")

# share 0: an exclusive open (reading is refused too); 1 = FILE_SHARE_READ: reading works, replacing does not
HOLD = (
    "import ctypes, sys, time\n"
    "k = ctypes.WinDLL('kernel32', use_last_error=True)\n"
    "k.CreateFileW.restype = ctypes.c_void_p\n"
    "h = k.CreateFileW(sys.argv[1], 0x80000000, int(sys.argv[3]), None, 3, 0, None)\n"
    "assert h not in (None, ctypes.c_void_p(-1).value), ctypes.get_last_error()\n"
    "print('open', flush=True)\n"
    "time.sleep(float(sys.argv[2]))\n"
    "k.CloseHandle(ctypes.c_void_p(h))\n"
)


def hold(path: Path, seconds: float, share: int = 1) -> subprocess.Popen[str]:
    p = subprocess.Popen([sys.executable, "-c", HOLD, str(path), str(seconds), str(share)],
                         stdout=subprocess.PIPE, text=True)
    assert p.stdout is not None and p.stdout.readline().strip() == "open"
    return p


def leftovers(folder: Path) -> list[str]:
    return sorted(p.name for p in folder.iterdir() if p.name.startswith(".bt-license-"))


@windows
def test_save_waits_for_a_short_hold(tmp_path):
    store = SecureStore(tmp_path / "license.dat")
    store.save({"n": 1})
    p = hold(store.path, 0.5)
    t0 = time.monotonic()
    store.save({"n": 2})
    waited = time.monotonic() - t0
    p.wait()
    assert store.load() == {"n": 2}
    assert 0.2 < waited < store_module.BUSY_RETRY_SECONDS
    assert leftovers(tmp_path) == []


@windows
def test_save_gives_up_after_the_bound_and_keeps_the_old_file(tmp_path, monkeypatch):
    monkeypatch.setattr(store_module, "BUSY_RETRY_SECONDS", 0.3)
    store = SecureStore(tmp_path / "license.dat")
    store.save({"n": 1})
    p = hold(store.path, 3)
    t0 = time.monotonic()
    with pytest.raises(StoreBusyError) as e:
        store.save({"n": 2})
    assert time.monotonic() - t0 < 2  # bounded: does not wait for the holder
    assert isinstance(e.value, PermissionError)  # existing `except OSError` handlers still see it
    p.wait()
    assert store.load() == {"n": 1}  # previous content intact, never half written
    assert leftovers(tmp_path) == []


@windows
def test_load_waits_for_an_exclusive_hold(tmp_path):
    store = SecureStore(tmp_path / "license.dat")
    store.save({"n": 1})
    p = hold(store.path, 0.5, share=0)
    assert store.load() == {"n": 1}
    p.wait()


@windows
def test_update_through_a_short_hold(tmp_path):
    store = SecureStore(tmp_path / "license.dat")
    store.save({"lease": "x"})
    p = hold(store.path, 0.4)
    assert store.update(high_water="2026-12-23T00:00:00+00:00") == {"lease": "x",
                                                                    "high_water": "2026-12-23T00:00:00+00:00"}
    p.wait()


def test_other_permission_errors_are_not_retried(tmp_path, monkeypatch):
    store = SecureStore(tmp_path / "license.dat", use_dpapi=False)
    calls = []

    def refuse(src, dst):
        calls.append(dst)
        raise PermissionError(1, "operation not permitted")  # neither a sharing violation nor EACCES

    monkeypatch.setattr(store_module.os, "replace", refuse)
    with pytest.raises(PermissionError) as e:
        store.save({"n": 1})
    assert not isinstance(e.value, StoreBusyError)
    assert len(calls) == 1
    assert leftovers(tmp_path) == []
