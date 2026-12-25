"""Background jobs of the engine host (import, training, export, prediction).

A job runs in its own thread; the UI polls `job.get`. Jobs belong to the project that was open when they
started and are cancelled before that project closes. Only the fields in `public()` leave the host.

B-09: with a history file (the app data folder, not the Project) finished jobs are listed again after the app
restarts: kind, project, status, times, progress, a small result reference and the error summary. Jobs that were
still running when the app closed come back as failed with BT-ENG-2208; nothing is resumed by itself. The file is
written atomically at the start and end of each job (and at most every few seconds while the UI polls), kept to
the newest HISTORY_LIMIT jobs; a damaged file is set aside and the history starts again.
"""
from __future__ import annotations

import contextlib
import json
import os
import threading
import time
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .rpc import INVALID_PARAMS, RpcError, app_error, log

JOB_NOT_FOUND = "BT-ENG-2206"
JOB_INTERRUPTED = "BT-ENG-2208"  # B-09: the app closed (or crashed) while this job ran
KEEP_FINISHED = 50
HISTORY_LIMIT = 100
HISTORY_VERSION = 1
FLUSH_SECONDS = 5.0
MAX_DETAIL_CHARS = 1000
STATUSES = ("running", "completed", "failed", "cancelled")


class Job:
    def __init__(self, kind: str, project: str) -> None:
        self.id = str(uuid.uuid4())
        self.kind = kind
        self.project = project
        self.status = "running"  # running | completed | failed | cancelled
        self.progress = 0.0
        self.detail: dict[str, Any] = {}
        self.result: Any = None
        self.result_ref: dict[str, Any] | None = None  # B-09: what a restored job still knows of its result
        self.error: dict[str, Any] | None = None
        self.cancel = threading.Event()
        self.thread: threading.Thread | None = None
        self.on_cancel: Callable[[], None] | None = None
        self.started_at = time.time()
        self.finished_at: float | None = None

    def public(self) -> dict[str, Any]:
        return {"id": self.id, "kind": self.kind, "project": self.project, "status": self.status,
                "progress": self.progress, "detail": dict(self.detail), "result": self.result,
                "result_ref": self.result_ref if self.result_ref is not None else result_ref(self.result),
                "error": self.error, "started_at": self.started_at, "finished_at": self.finished_at}

    def summary(self) -> dict[str, Any]:
        """What the job manager lists: no result payload (it can be large)."""
        out = self.public()
        out.pop("result")
        return out

    def record(self) -> dict[str, Any]:
        """What the history file keeps (B-09): small, no result payload, no large details."""
        out = self.summary()
        detail = out["detail"]
        try:
            small = len(json.dumps(detail)) <= MAX_DETAIL_CHARS
        except (TypeError, ValueError):
            small = False
        out["detail"] = detail if small else {}
        return out


def _ref_key(key: str) -> bool:
    return key == "id" or key.endswith(("_id", "path", "folder", "file"))


def result_ref(result: Any) -> dict[str, Any] | None:
    """The identifiers in a job result (run id, model id, output path), never the payload itself."""
    if not isinstance(result, dict):
        return None
    ref = {k: v for k, v in result.items()
           if isinstance(k, str) and _ref_key(k) and isinstance(v, (str, int, float)) and not isinstance(v, bool)
           and len(str(v)) <= 500}
    return ref or None


def _restored(data: Any) -> Job | None:
    """One history entry back as a finished Job, or None when it is not one we wrote."""
    if not isinstance(data, dict):
        return None
    job_id, kind, project, status = data.get("id"), data.get("kind"), data.get("project"), data.get("status")
    started, progress = data.get("started_at"), data.get("progress")
    if not (isinstance(job_id, str) and isinstance(kind, str) and isinstance(project, str) and status in STATUSES
            and isinstance(started, (int, float)) and isinstance(progress, (int, float))):
        return None
    job = Job(kind, project)
    job.id, job.started_at, job.progress = job_id, float(started), min(max(float(progress), 0.0), 1.0)
    finished = data.get("finished_at")
    job.finished_at = float(finished) if isinstance(finished, (int, float)) else None
    detail, ref, error = data.get("detail"), data.get("result_ref"), data.get("error")
    job.detail = detail if isinstance(detail, dict) else {}
    job.result_ref = ref if isinstance(ref, dict) else None
    job.error = error if isinstance(error, dict) else None
    if status == "running":  # the app closed before it finished: never completed, never resumed
        job.status = "failed"
        job.error = {"code": JOB_INTERRUPTED, "message": "the app closed while this job was running",
                     "reason": "interrupted"}
    else:
        job.status = status
    return job


class JobFailed(Exception):
    def __init__(self, code: str, message: str, **extra: Any) -> None:
        super().__init__(message)
        self.payload = {"code": code, "message": message, **extra}


# Task 3 (BT-03.02): the Background Job Manager (every job, finished ones included) is `forge.app.background_jobs`
# in the licence catalog (Lite: no). Same error codes as the project service's licence checks.
JOB_MANAGER_FEATURE = "forge.app.background_jobs"
TASK_NOT_LICENSED = "BT-ENG-2006"
LICENSE_READ_ONLY = "BT-ENG-2007"


class Jobs:
    def __init__(self, history: Path | None = None, license_status: Callable[[], Any] | None = None) -> None:
        """`license_status` returns the current LicenseStatus (or None); the host always passes it. Left out only by
        tests of the job mechanics, which then see the manager unchecked."""
        self._license_status = license_status
        self._jobs: dict[str, Job] = {}
        self._lock = threading.Lock()
        self._history = history
        self._write_lock = threading.Lock()
        self._flushed = 0.0
        if history is not None:
            self._load(history)

    # ---- history (B-09) -------------------------------------------------------------------------------------

    def _load(self, path: Path) -> None:
        try:
            raw = path.read_bytes()
        except FileNotFoundError:
            return
        except OSError as exc:
            log("job_history_unreadable", error=type(exc).__name__)
            return
        try:
            data = json.loads(raw.decode("utf-8"))
            entries = data["jobs"] if isinstance(data, dict) else None
            if not isinstance(entries, list):
                raise ValueError("no job list")
            jobs = [_restored(e) for e in entries]
            if any(j is None for j in jobs):
                raise ValueError("unknown entry")
        except (ValueError, KeyError, UnicodeDecodeError) as exc:
            log("job_history_damaged", error=type(exc).__name__)
            with contextlib.suppress(OSError):  # keep it for support; the history starts again
                os.replace(path, path.with_name(f"{path.stem}.damaged.json"))
            return
        restored = sorted((j for j in jobs if j is not None), key=lambda j: j.started_at)[-HISTORY_LIMIT:]
        for job in restored:
            self._jobs.setdefault(job.id, job)
        if any(e.get("status") == "running" for e in entries):
            self.flush(force=True)  # written once as interrupted

    def flush(self, force: bool = False) -> None:
        """Write the history file (atomic). Without `force`, at most every FLUSH_SECONDS."""
        if self._history is None:
            return
        now = time.monotonic()
        if not force and now - self._flushed < FLUSH_SECONDS:
            return
        self._flushed = now
        with self._lock:
            records = [j.record() for j in sorted(self._jobs.values(), key=lambda j: j.started_at)][-HISTORY_LIMIT:]
        body = json.dumps({"version": HISTORY_VERSION, "jobs": records}, ensure_ascii=False)
        with self._write_lock:
            tmp = self._history.with_name(f"{self._history.name}.{os.getpid()}.tmp")
            try:
                self._history.parent.mkdir(parents=True, exist_ok=True)
                tmp.write_text(body, encoding="utf-8")
                for attempt in range(5):  # Windows: a virus scanner or backup tool may hold the file a moment
                    try:
                        os.replace(tmp, self._history)
                        break
                    except PermissionError:
                        if attempt == 4:
                            raise
                        time.sleep(0.05 * (attempt + 1))
            except OSError as exc:  # history is a convenience: never fail a job because of it
                log("job_history_not_written", error=type(exc).__name__)
                with contextlib.suppress(OSError):
                    tmp.unlink(missing_ok=True)

    def _maybe_flush(self) -> None:
        if self._history is not None and any(j.status == "running" for j in list(self._jobs.values())):
            self.flush()

    # ---- jobs -----------------------------------------------------------------------------------------------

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
            self.flush(force=True)

        with self._lock:
            self._jobs[job.id] = job
            self._trim()
        self.flush(force=True)
        job.thread = threading.Thread(target=run, name=f"job-{kind}", daemon=True)
        job.thread.start()
        return job

    def _trim(self) -> None:
        keep = HISTORY_LIMIT if self._history is not None else KEEP_FINISHED
        done = sorted((j for j in self._jobs.values() if j.status != "running"), key=lambda j: j.started_at)
        for j in done[:-keep]:
            self._jobs.pop(j.id, None)

    def running(self, kind: str | None = None) -> list[Job]:
        with self._lock:
            return [j for j in self._jobs.values() if j.status == "running" and (kind is None or j.kind == kind)]

    def get(self, params: dict[str, Any]) -> dict[str, Any]:
        job_id = params.get("id")
        if not isinstance(job_id, str):
            raise RpcError(INVALID_PARAMS, "id must be a string")
        self._maybe_flush()
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                raise app_error(JOB_NOT_FOUND, "no such job")
            return job.public()

    def _require_manager(self) -> None:
        """The whole job list is the Background Job Manager: a usable licence that includes it (checked here, in the
        engine, not only in the UI). Following a job one already has (job.get / job.cancel by id, whose start was
        checked against its own feature) and the running jobs a page reconnects to (`active: true`, e.g. AI engine
        set-up, open to every edition) are not the manager and stay open."""
        if self._license_status is None:
            return
        st = self._license_status()
        if st is None or not st.state.usable:
            raise app_error(LICENSE_READ_ONLY, "the licence does not allow this now",
                            state=None if st is None else st.state.value, feature=JOB_MANAGER_FEATURE)
        if not st.has(JOB_MANAGER_FEATURE):
            raise app_error(TASK_NOT_LICENSED, "this licence does not include the Background Job Manager",
                            feature=JOB_MANAGER_FEATURE)

    def list(self, params: dict[str, Any]) -> dict[str, Any]:
        """Jobs newest first; `active: true` keeps only running ones."""
        active = params.get("active", False)
        if not isinstance(active, bool) or set(params) - {"active"}:
            raise RpcError(INVALID_PARAMS, "only `active` (bool) is accepted")
        if not active:
            self._require_manager()
        self._maybe_flush()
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
