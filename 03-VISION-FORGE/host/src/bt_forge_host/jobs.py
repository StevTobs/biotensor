"""Background jobs of the engine host (import, training, export, prediction).

A job runs in its own thread; the UI polls `job.get`. Jobs belong to the project that was open when they
started and are cancelled before that project closes. Only the fields in `public()` leave the host.
"""
from __future__ import annotations

import threading
import time
import uuid
from collections.abc import Callable
from typing import Any

from .rpc import INVALID_PARAMS, RpcError, app_error, log

JOB_NOT_FOUND = "BT-ENG-2206"
KEEP_FINISHED = 50


class Job:
    def __init__(self, kind: str, project: str) -> None:
        self.id = str(uuid.uuid4())
        self.kind = kind
        self.project = project
        self.status = "running"  # running | completed | failed | cancelled
        self.progress = 0.0
        self.detail: dict[str, Any] = {}
        self.result: Any = None
        self.error: dict[str, Any] | None = None
        self.cancel = threading.Event()
        self.thread: threading.Thread | None = None
        self.on_cancel: Callable[[], None] | None = None
        self.started_at = time.time()
        self.finished_at: float | None = None

    def public(self) -> dict[str, Any]:
        return {"id": self.id, "kind": self.kind, "status": self.status, "progress": self.progress,
                "detail": dict(self.detail), "result": self.result, "error": self.error,
                "started_at": self.started_at, "finished_at": self.finished_at}

    def summary(self) -> dict[str, Any]:
        """What the job manager lists: no result payload (it can be large)."""
        out = self.public()
        out.pop("result")
        return out


class JobFailed(Exception):
    def __init__(self, code: str, message: str, **extra: Any) -> None:
        super().__init__(message)
        self.payload = {"code": code, "message": message, **extra}


class Jobs:
    def __init__(self) -> None:
        self._jobs: dict[str, Job] = {}
        self._lock = threading.Lock()

    def start(self, kind: str, project: str, work: Callable[[Job], Any]) -> Job:
        job = Job(kind, project)

        def run() -> None:
            try:
                result = work(job)
                with self._lock:
                    job.result = result
                    job.status = "cancelled" if job.cancel.is_set() and result is None else "completed"
                    job.progress = 1.0 if job.status == "completed" else job.progress
            except JobFailed as exc:
                with self._lock:
                    job.status, job.error = "failed", exc.payload
            except Exception as exc:  # noqa: BLE001 (never let a job thread die silently)
                log("job_crashed", kind=kind, error=type(exc).__name__)
                with self._lock:
                    job.status, job.error = "failed", {"code": "BT-ENG-3010", "message": "unexpected error"}
            with self._lock:
                job.finished_at = time.time()
            log("job_finished", kind=kind, status=job.status)

        with self._lock:
            self._jobs[job.id] = job
            self._trim()
        job.thread = threading.Thread(target=run, name=f"job-{kind}", daemon=True)
        job.thread.start()
        return job

    def _trim(self) -> None:
        done = [j for j in self._jobs.values() if j.status != "running"]
        for j in done[:-KEEP_FINISHED]:
            self._jobs.pop(j.id, None)

    def running(self, kind: str | None = None) -> list[Job]:
        with self._lock:
            return [j for j in self._jobs.values() if j.status == "running" and (kind is None or j.kind == kind)]

    def get(self, params: dict[str, Any]) -> dict[str, Any]:
        job_id = params.get("id")
        if not isinstance(job_id, str):
            raise RpcError(INVALID_PARAMS, "id must be a string")
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                raise app_error(JOB_NOT_FOUND, "no such job")
            return job.public()

    def list(self, params: dict[str, Any]) -> dict[str, Any]:
        """Jobs newest first; `active: true` keeps only running ones."""
        active = params.get("active", False)
        if not isinstance(active, bool) or set(params) - {"active"}:
            raise RpcError(INVALID_PARAMS, "only `active` (bool) is accepted")
        with self._lock:
            jobs = sorted(self._jobs.values(), key=lambda j: j.started_at, reverse=True)
            return {"jobs": [j.summary() for j in jobs if not active or j.status == "running"]}

    def cancel(self, params: dict[str, Any]) -> dict[str, Any]:
        job_id = params.get("id")
        with self._lock:
            job = self._jobs.get(job_id) if isinstance(job_id, str) else None
        if job is None:
            raise app_error(JOB_NOT_FOUND, "no such job")
        if job.status != "running":
            return {"cancelled": False}
        self._cancel(job)
        return {"cancelled": True}

    @staticmethod
    def _cancel(job: Job) -> None:
        job.cancel.set()
        if job.on_cancel:
            job.on_cancel()

    def stop_project(self, project: str, timeout: float = 30.0) -> None:
        """Cancel every job on `project` and wait for them (the project is about to close)."""
        with self._lock:
            jobs = [j for j in self._jobs.values() if j.project == project and j.status == "running"]
        for job in jobs:
            self._cancel(job)
        for job in jobs:
            if job.thread:
                job.thread.join(timeout)

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        return {"job.get": self.get, "job.list": self.list, "job.cancel": self.cancel}
