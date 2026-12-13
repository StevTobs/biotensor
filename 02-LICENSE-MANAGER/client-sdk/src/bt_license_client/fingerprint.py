"""Privacy-preserving device fingerprint (BT-03.01.28).

Only salted SHA-256 hashes leave the computer; raw identifiers (serial numbers, host name) are never sent.
The server keeps the per-component hashes so that replacing one part (disk, network card) does not
count as a new computer, while replacing most of them does.
"""
from __future__ import annotations

import hashlib
import json
import platform
import subprocess
import sys
import uuid
from pathlib import Path

SALT = b"BIOTENSOR-device-v1:"


def _hash(value: str) -> str:
    return hashlib.sha256(SALT + value.strip().lower().encode("utf-8")).hexdigest()


def _machine_guid() -> str:
    if sys.platform == "win32":  # pragma: no cover - platform specific
        import winreg

        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Cryptography") as key:
            return str(winreg.QueryValueEx(key, "MachineGuid")[0])
    for p in ("/etc/machine-id", "/var/lib/dbus/machine-id"):
        if Path(p).exists():
            return Path(p).read_text().strip()
    if sys.platform == "darwin":  # pragma: no cover
        out = subprocess.run(["/usr/sbin/ioreg", "-rd1", "-c", "IOPlatformExpertDevice"], capture_output=True,
                             text=True, timeout=5, check=False).stdout
        for line in out.splitlines():
            if "IOPlatformUUID" in line:
                return line.split('"')[-2]
    return ""


def collect_components() -> dict[str, str]:
    """Four independent signals; each may be empty on unusual systems (then it is just less useful)."""
    raw = {
        "machine": _machine_guid(),
        "cpu": f"{platform.machine()}|{platform.processor()}|{_cpu_count()}",
        "mac": _mac(),
        "os": f"{platform.system()}|{platform.release()}",
    }
    return {k: _hash(v) for k, v in raw.items()}


def _mac() -> str:
    """MAC address, or "" when the OS does not expose one.

    uuid.getnode() then returns a RANDOM number with the multicast bit set, different in every process,
    which made each start look like new hardware ("hardware changed since the lease was issued").
    """
    node = uuid.getnode()
    return "" if node & (1 << 40) else f"{node:012x}"


def _cpu_count() -> int:
    import os

    return os.cpu_count() or 0


def fingerprint(components: dict[str, str]) -> str:
    return hashlib.sha256(json.dumps(components, sort_keys=True).encode()).hexdigest()
