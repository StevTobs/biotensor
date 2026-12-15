"""Single-writer lock for a Vision Forge Project (BT-04.01.05 Open Project).

A Project opened for editing gets `project.lock` in its folder, created atomically (O_EXCL). Another program
that finds a lock held by a live process on the same computer, or by any process on another computer (a
shared network folder), does not open the Project for editing. A lock left behind by a process that has ended
on this computer (crash, power loss) is taken over.

The lock file holds only the process id, the computer name and the time: no customer data.
"""
from __future__ import annotations

import json
import os
import platform
import sys
from datetime import UTC, datetime
from pathlib import Path

LOCK_NAME = "project.lock"


class LockedByOther(Exception):
    def __init__(self, host: str | None, same_computer: bool):
        super().__init__("project is open in another program")
        self.host, self.same_computer = host, same_computer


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
        """Raises LockedByOther, or OSError when the folder cannot be written."""
        for _attempt in range(2):
            try:
                fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
            except FileExistsError:
                if not self._stale():
                    raise
                self.path.unlink(missing_ok=True)  # left by a process that ended on this computer
                continue
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump({"pid": os.getpid(), "host": _computer(),
                           "opened_at": datetime.now(UTC).isoformat(timespec="seconds")}, f)
            self.held = True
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
        if pid_alive(pid):
            raise LockedByOther(host, True)
        return True

    def release(self) -> None:
        if not self.held:
            return
        self.held = False
        try:
            info = json.loads(self.path.read_text("utf-8"))
            if int(info.get("pid", -1)) == os.getpid():
                self.path.unlink()
        except (OSError, ValueError, TypeError):
            pass
