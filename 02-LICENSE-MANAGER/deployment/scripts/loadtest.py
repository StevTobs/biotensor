"""Load, stress and soak test for a running License Server (BT-06.02.05-08).

    uv run python deployment/scripts/loadtest.py --url http://127.0.0.1:18080 --requests 2000 --concurrency 20
    uv run python deployment/scripts/loadtest.py --url ... --duration 86400 --concurrency 10 --pid <server pid>

Traffic is a fixed mix of public calls that touch the database: readiness, public keys, the update manifest
(signed) and opt-in telemetry with SAMPLE data. Nothing here signs in or touches customer records, so it is safe
against staging. Against production it is not: telemetry counters would grow - use staging.

Rate limits stop a single IP long before the server is saturated, so for a capacity number run the server with
BT_LICENSE_RATE_LIMITS=false (staging only). With --pid the server's memory is sampled to spot leaks.
Prints one JSON report; exit 1 when an error budget or latency target is broken.
"""
from __future__ import annotations

import argparse
import json
import statistics
import sys
import threading
import time
import uuid
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx

TELEMETRY = {"schema_version": 1, "product": "vision-forge", "app_version": "1.0.0", "os": "windows",
             "events": [{"name": "app_started"}, {"name": "inference_session", "value": "cpu"}]}


def rss_bytes(pid: int) -> int | None:
    """Resident memory of another process, without third-party packages."""
    status = Path(f"/proc/{pid}/status")
    if status.exists():
        for line in status.read_text().splitlines():
            if line.startswith("VmRSS:"):
                return int(line.split()[1]) * 1024
        return None
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes

        class Counters(ctypes.Structure):
            _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD)] + [
                (n, ctypes.c_size_t) for n in ("PeakWorkingSetSize", "WorkingSetSize", "QuotaPeakPagedPoolUsage",
                                               "QuotaPagedPoolUsage", "QuotaPeakNonPagedPoolUsage",
                                               "QuotaNonPagedPoolUsage", "PagefileUsage", "PeakPagefileUsage")]

        handle = ctypes.windll.kernel32.OpenProcess(0x1000 | 0x0010, False, pid)  # QUERY_LIMITED_INFORMATION | VM_READ
        if not handle:
            return None
        try:
            c = Counters()
            c.cb = ctypes.sizeof(c)
            if not ctypes.windll.psapi.GetProcessMemoryInfo(handle, ctypes.byref(c), c.cb):
                return None
            return int(c.WorkingSetSize)
        finally:
            ctypes.windll.kernel32.CloseHandle(handle)
    return None


def server_pid(pid: int) -> int:
    """The process that really runs the server. On Windows a venv's python.exe is a launcher that starts the
    real interpreter as a child, so follow single children down to the last one."""
    while True:
        kids = _children(pid)
        if len(kids) != 1:
            return pid
        pid = kids[0]


def _children(pid: int) -> list[int]:
    proc = Path("/proc")
    if proc.exists():
        out = []
        for d in proc.iterdir():
            if d.name.isdigit():
                try:
                    if int((d / "stat").read_text().rsplit(")", 1)[1].split()[1]) == pid:
                        out.append(int(d.name))
                except (OSError, IndexError, ValueError):
                    pass
        return out
    if sys.platform != "win32":
        return []
    import ctypes
    from ctypes import wintypes

    class Entry(ctypes.Structure):
        _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
                    ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD),
                    ("cntThreads", wintypes.DWORD), ("th32ParentProcessID", wintypes.DWORD),
                    ("pcPriClassBase", ctypes.c_long), ("dwFlags", wintypes.DWORD), ("szExeFile", ctypes.c_char * 260)]

    k32 = ctypes.windll.kernel32
    k32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    snap = k32.CreateToolhelp32Snapshot(0x2, 0)  # TH32CS_SNAPPROCESS
    out = []
    try:
        e = Entry()
        e.dwSize = ctypes.sizeof(e)
        ok = k32.Process32First(snap, ctypes.byref(e))
        while ok:
            if e.th32ParentProcessID == pid:
                out.append(int(e.th32ProcessID))
            ok = k32.Process32Next(snap, ctypes.byref(e))
    finally:
        k32.CloseHandle(snap)
    return out


class Run:
    def __init__(self, url: str, timeout: float):
        self.client = httpx.Client(base_url=url.rstrip("/"), timeout=timeout,
                                   limits=httpx.Limits(max_connections=1000, max_keepalive_connections=200))
        self.lock = threading.Lock()
        self.latencies: dict[str, list[float]] = {}
        self.statuses: Counter[str] = Counter()

    def one(self, i: int) -> None:
        kind = ("readyz", "keys", "updates", "telemetry")[i % 4]
        started = time.perf_counter()
        try:
            if kind == "readyz":
                r = self.client.get("/readyz")
            elif kind == "keys":
                r = self.client.get("/v1/keys")
            elif kind == "updates":
                r = self.client.get("/v1/updates/vision-forge", params={"current": "0.0.1"})
            else:
                r = self.client.post("/v1/telemetry", json={**TELEMETRY, "install_id": str(uuid.uuid4())})
            status = str(r.status_code)
        except httpx.TransportError as exc:
            status = type(exc).__name__
        ms = (time.perf_counter() - started) * 1000
        with self.lock:
            self.latencies.setdefault(kind, []).append(ms)
            self.statuses[status] += 1


def _pct(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    return round(ordered[min(len(ordered) - 1, round(p / 100 * (len(ordered) - 1)))], 1)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--url", required=True)
    ap.add_argument("--requests", type=int, default=2000, help="total requests (ignored with --duration)")
    ap.add_argument("--duration", type=float, default=0, help="seconds to keep going (soak test)")
    ap.add_argument("--concurrency", type=int, default=20)
    ap.add_argument("--timeout", type=float, default=10)
    ap.add_argument("--pid", type=int, help="server process id, to sample its memory")
    ap.add_argument("--sample-every", type=float, default=5, help="memory sample interval in seconds")
    ap.add_argument("--max-error-rate", type=float, default=0.0, help="allowed share of 5xx / transport errors")
    ap.add_argument("--max-p95-ms", type=float, default=0, help="fail when p95 is above this (0 = report only)")
    args = ap.parse_args(argv)

    run = Run(args.url, args.timeout)
    if args.pid:
        args.pid = server_pid(args.pid)
    memory: list[tuple[float, int]] = []
    stop = threading.Event()

    def sampler() -> None:
        while not stop.is_set():
            rss = rss_bytes(args.pid) if args.pid else None
            if rss:
                memory.append((round(time.perf_counter() - t0, 1), rss))
            stop.wait(args.sample_every)

    t0 = time.perf_counter()
    th = threading.Thread(target=sampler, daemon=True)
    th.start()
    with ThreadPoolExecutor(max_workers=args.concurrency) as pool:
        if args.duration:
            i = 0
            while time.perf_counter() - t0 < args.duration:
                list(pool.map(run.one, range(i, i + args.concurrency * 10)))
                i += args.concurrency * 10
        else:
            list(pool.map(run.one, range(args.requests)))
    elapsed = time.perf_counter() - t0
    stop.set()
    th.join()
    if args.pid and (rss := rss_bytes(args.pid)):
        memory.append((round(elapsed, 1), rss))

    every = [x for v in run.latencies.values() for x in v]
    total = len(every)
    errors = sum(n for s, n in run.statuses.items() if not s.isdigit() or s.startswith("5"))
    report = {
        "requests": total,
        "seconds": round(elapsed, 1),
        "throughput_rps": round(total / elapsed, 1) if elapsed else 0,
        "concurrency": args.concurrency,
        "statuses": dict(run.statuses),
        "error_rate": round(errors / total, 4) if total else 0,
        "latency_ms": {"p50": _pct(every, 50), "p95": _pct(every, 95), "p99": _pct(every, 99),
                       "max": round(max(every), 1) if every else 0,
                       "mean": round(statistics.fmean(every), 1) if every else 0},
        "by_call_p95_ms": {k: _pct(v, 95) for k, v in sorted(run.latencies.items())},
    }
    if memory:
        first = memory[min(1, len(memory) - 1)][1]  # skip the very first sample: start-up allocations
        report["memory_mb"] = {"first": round(first / 2**20, 1), "last": round(memory[-1][1] / 2**20, 1),
                               "peak": round(max(m for _, m in memory) / 2**20, 1), "samples": len(memory)}
    print(json.dumps(report, indent=2))
    failed = report["error_rate"] > args.max_error_rate or (args.max_p95_ms and report["latency_ms"]["p95"]
                                                           > args.max_p95_ms)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
