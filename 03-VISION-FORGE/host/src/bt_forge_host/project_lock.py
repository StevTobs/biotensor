"""Single-writer lock for a Vision Forge Project (BT-04.01.05 Open Project).

A Project opened for editing gets `project.lock` in its folder, created atomically (O_EXCL). Another program
that finds a lock held by a live process on the same computer, or by any process on another computer (a
shared network folder), does not open the Project for editing. A lock left behind by a process that has ended
on this computer (crash, power loss) is taken over, and so is one this program left behind itself (B-06).

Windows does not delete a file that another program has open (antivirus, backup and sync tools do this for a
moment after a file is written): deleting the lock waits for that for a bounded time (BUSY_RETRY_SECONDS).

The lock file holds only the process id, the computer name and the time: no customer data.
"""
from __future__ import annotations

import json
import os
import platform
import sys
import threading
import time
from datetime import UTC, datetime
from pathlib import Path

from .rpc import log

LOCK_NAME = "project.lock"
BUSY_RETRY_SECONDS = 2.0
_SHARING_VIOLATION = 32  # ERROR_SHARING_VIOLATION: another program has the file open without FILE_SHARE_DELETE

# Lock files held by a ProjectLock of this process (normalised paths). A lock file with this process id that is
# not here was left behind by an earlier close that could not delete it: it is not in use.
_held: set[str] = set()
_held_guard = threading.Lock()


class LockedByOther(Exception):
    def __init__(self, host: str | None, same_computer: bool):
        super().__init__("project is open in another program")
        self.host, self.same_computer = host, same_computer


class LockBusy(OSError):
    """A lock that is not in use could not be deleted: another program kept the file open past the bound."""


def _key(path: Path) -> str:
    return os.path.normcase(os.path.abspath(path))


def _unlink(path: Path) -> None:
    """Deletes `path`; waits up to BUSY_RETRY_SECONDS while another program has it open (Windows)."""
    deadline = time.monotonic() + BUSY_RETRY_SECONDS
    delay = 0.01
    while True:
        try:
            path.unlink(missing_ok=True)
            return
        except PermissionError as exc:
            if sys.platform != "win32" or getattr(exc, "winerror", None) != _SHARING_VIOLATION:
                raise
            if time.monotonic() >= deadline:
                raise LockBusy(exc.errno, "the lock file is in use by another program", str(path)) from exc
            time.sleep(delay)
            delay = min(delay * 2, 0.2)


def _computer() -> str:
    return platform.node() or "unknown"


def pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if pid == os.getpid():
        return True
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.OpenProcess.restype = wintypes.HANDLE
        process_query_limited_information, still_active = 0x1000, 259
        handle = kernel32.OpenProcess(process_query_limited_information, False, pid)
        if not handle:
            return ctypes.get_last_error() == 5  # access denied: the process exists
        try:
            code = wintypes.DWORD()
            if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return True
            return code.value == still_active
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)  # POSIX only: signal 0 checks existence (on Windows 0 would be CTRL_C_EVENT)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


class ProjectLock:
    def __init__(self, folder: Path):
        self.path = folder / LOCK_NAME
        self.held = False

    def acquire(self) -> None:
        """Raises LockedByOther; LockBusy when an unused lock stays open in another program; OSError when the
        folder cannot be written."""
        with _held_guard:  # another ProjectLock of this process must not take over between the check and the write
            for _attempt in range(2):
                try:
                    fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
                except FileExistsError:
                    if not self._stale():
                        raise
                    _unlink(self.path)  # left by a process that ended on this computer, or by this one
                    continue
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    json.dump({"pid": os.getpid(), "host": _computer(),
                               "opened_at": datetime.now(UTC).isoformat(timespec="seconds")}, f)
                self.held = True
                _held.add(_key(self.path))
                return
        raise LockedByOther(None, True)

    def _stale(self) -> bool:
        try:
            info = json.loads(self.path.read_text("utf-8"))
            pid, host = int(info["pid"]), str(info["host"])
        except (OSError, ValueError, KeyError, TypeError):
            # Unreadable lock: treat as stale only when it is old enough not to be mid-write.
            try:
                age = datetime.now(UTC).timestamp() - self.path.stat().st_mtime
            except OSError:
                return True
            if age > 10:
                return True
            raise LockedByOther(None, True) from None
        if host != _computer():
            raise LockedByOther(host, False)
        if pid == os.getpid():
            if _key(self.path) in _held:
                raise LockedByOther(host, True)  # another service of this program has it open
            return True  # this program's own lock, left behind by a close that could not delete it
        if pid_alive(pid):
            raise LockedByOther(host, True)
        return True

    def release(self) -> None:
        if not self.held:
            return
        self.held = False
        with _held_guard:
            _held.discard(_key(self.path))
            try:
                info = json.loads(self.path.read_text("utf-8"))
                if int(info.get("pid", -1)) == os.getpid():
                    _unlink(self.path)
            except LockBusy:
                # Still open in another program: the file stays. This program takes it over when it opens the
                # Project again; another program does once this one has ended.
                log("project_lock_left", reason="in_use_by_another_program")
            except (OSError, ValueError, TypeError):
                pass
