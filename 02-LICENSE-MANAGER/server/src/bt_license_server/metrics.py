"""In-process request metrics for the admin System page (BT-06.01.11).

Per worker process and kept in memory only (reset on restart): enough to see "is the API answering, how fast,
how many errors right now" without new infrastructure. Long-term history belongs to the uptime monitor
(08-INFRASTRUCTURE/ops/healthcheck.sh) and the JSON request log. No paths, IPs or user data are kept here.
"""
from __future__ import annotations

import threading
import time
from collections import deque
from typing import Any

WINDOW_SECONDS = 15 * 60
MAX_SAMPLES = 20_000


class RequestMetrics:
    def __init__(self) -> None:
        self.started = time.time()
        self._lock = threading.Lock()
        self._samples: deque[tuple[float, int, float]] = deque(maxlen=MAX_SAMPLES)  # (time, status, ms)
        self.total = 0
        self.server_errors = 0

    def record(self, status: int, ms: float) -> None:
        with self._lock:
            self._samples.append((time.time(), status, ms))
            self.total += 1
            if status >= 500:
                self.server_errors += 1

    def snapshot(self) -> dict[str, Any]:
        now = time.time()
        with self._lock:
            recent = [(s, ms) for t, s, ms in self._samples if now - t <= WINDOW_SECONDS]
            total, errors = self.total, self.server_errors
        lat = sorted(ms for _, ms in recent)

        def pct(p: float) -> float | None:
            return round(lat[min(len(lat) - 1, int(p * len(lat)))], 1) if lat else None

        n = len(recent)
        return {"uptime_seconds": int(now - self.started), "requests_total": total, "server_errors_total": errors,
                "window_minutes": WINDOW_SECONDS // 60, "window_requests": n,
                "window_4xx": sum(1 for s, _ in recent if 400 <= s < 500),
                "window_5xx": sum(1 for s, _ in recent if s >= 500),
                "window_5xx_rate": round(sum(1 for s, _ in recent if s >= 500) / n, 4) if n else 0,
                "latency_ms_p50": pct(0.50), "latency_ms_p95": pct(0.95)}
