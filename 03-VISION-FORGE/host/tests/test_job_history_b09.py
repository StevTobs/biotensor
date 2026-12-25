"""B-09: background job history survives an app restart (sample jobs, a temporary data folder).

A restart is a new `Jobs` over the same history file, like a new host process. Jobs that were still running when
the app closed come back as failed with BT-ENG-2208 (never completed, never resumed).
"""
from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any

import pytest

from bt_forge_host.jobs import HISTORY_LIMIT, JOB_INTERRUPTED, JobFailed, Jobs


def wait(jobs: Jobs, job_id: str) -> dict[str, Any]:
    """Until the job thread has ended (its last history write is done), like an app that keeps running."""
    thread = jobs._jobs[job_id].thread
    assert thread is not None
    thread.join(10)
    assert not thread.is_alive(), "job did not finish"
    return jobs.get({"id": job_id})


def history(tmp_path: Path) -> Path:
    return tmp_path / "data" / "jobs" / "history.json"


def test_finished_jobs_are_listed_again_after_a_restart(tmp_path: Path) -> None:
    jobs = Jobs(history=history(tmp_path))
    ok = jobs.start("train", "C:/Projects/Sample", lambda j: {"run_id": 7, "metrics": {"acc": 0.9} | {}})
    bad = jobs.start("export", "C:/Projects/Sample",
                     lambda j: (_ for _ in ()).throw(JobFailed("BT-ENG-2204", "no model", reason="missing")))
    def cancellable(job: Any) -> None:
        job.cancel.wait(5)

    cut = jobs.start("predict", "C:/Projects/Sample", cancellable)
    jobs.cancel({"id": cut.id})
    for j in (ok, bad, cut):
        wait(jobs, j.id)

    again = Jobs(history=history(tmp_path))  # the app starts again
    listed = {j["id"]: j for j in again.list({})["jobs"]}
    assert listed[ok.id]["status"] == "completed" and listed[ok.id]["progress"] == 1.0
    assert listed[ok.id]["result_ref"] == {"run_id": 7}  # a reference, not the result payload
    assert listed[bad.id]["status"] == "failed"
    assert listed[bad.id]["error"] == {"code": "BT-ENG-2204", "message": "no model", "reason": "missing"}
    assert listed[cut.id]["status"] == "cancelled"
    for j in listed.values():
        assert j["project"] == "C:/Projects/Sample" and j["started_at"] and j["finished_at"]
    info = again.get({"id": ok.id})
    assert info["result"] is None and info["result_ref"] == {"run_id": 7}
    assert again.cancel({"id": ok.id}) == {"cancelled": False}
    assert again.running() == []


def test_a_job_cut_off_by_closing_the_app_is_not_completed_and_not_resumed(tmp_path: Path) -> None:
    jobs = Jobs(history=history(tmp_path))
    stop = threading.Event()
    started: list[int] = []

    def train(job: Any) -> None:
        started.append(1)
        job.progress = 0.4
        stop.wait(5)

    job = jobs.start("train", "C:/Projects/Sample", train)
    while not started:
        time.sleep(0.01)
    jobs.flush(force=True)  # the last progress written while it ran
    # the host process dies here: the job never finishes and that process writes nothing more
    jobs._history = None
    again = Jobs(history=history(tmp_path))
    info = again.get({"id": job.id})
    assert info["status"] == "failed" and info["error"]["code"] == JOB_INTERRUPTED
    assert info["progress"] == pytest.approx(0.4) and info["finished_at"] is None
    assert again.running() == [] and len(started) == 1  # not started again
    stop.set()
    # a third start keeps it the same way (written once)
    assert Jobs(history=history(tmp_path)).get({"id": job.id})["error"]["code"] == JOB_INTERRUPTED


def test_no_duplicates_and_the_history_stays_bounded(tmp_path: Path) -> None:
    for round_ in range(3):
        jobs = Jobs(history=history(tmp_path))
        for i in range(HISTORY_LIMIT // 2 + 5):
            wait(jobs, jobs.start("quality", "C:/Projects/Sample", lambda j, i=i: {"n": i}).id)
        ids = [j["id"] for j in jobs.list({})["jobs"]]
        assert len(ids) == len(set(ids)), round_
    saved = json.loads(history(tmp_path).read_text(encoding="utf-8"))["jobs"]
    assert len(saved) == HISTORY_LIMIT and len({j["id"] for j in saved}) == HISTORY_LIMIT
    listed = Jobs(history=history(tmp_path)).list({})["jobs"]
    assert len(listed) == HISTORY_LIMIT
    assert listed == sorted(listed, key=lambda j: j["started_at"], reverse=True)  # newest first


@pytest.mark.parametrize("content", [b"", b"{not json", b'{"jobs": "x"}', b'{"jobs": [{"id": 3}]}', b"\xff\xfe"])
def test_a_damaged_history_file_is_set_aside_and_jobs_still_work(tmp_path: Path, content: bytes) -> None:
    path = history(tmp_path)
    path.parent.mkdir(parents=True)
    path.write_bytes(content)
    jobs = Jobs(history=path)
    assert jobs.list({})["jobs"] == []
    wait(jobs, jobs.start("train", "C:/P", lambda j: None).id)
    assert len(Jobs(history=path).list({})["jobs"]) == 1
    if content:
        assert (path.parent / "history.damaged.json").read_bytes() == content  # kept for support


def test_history_written_atomically_and_unwritable_folder_does_not_break_jobs(tmp_path: Path) -> None:
    blocked = tmp_path / "file-not-folder"
    blocked.write_text("x", encoding="utf-8")
    jobs = Jobs(history=blocked / "history.json")  # cannot be created
    assert wait(jobs, jobs.start("train", "C:/P", lambda j: {"run_id": 1}).id)["status"] == "completed"
    jobs2 = Jobs(history=history(tmp_path))
    wait(jobs2, jobs2.start("train", "C:/P", lambda j: None).id)
    assert not list(history(tmp_path).parent.glob("*.tmp"))


def test_large_details_and_results_are_not_written(tmp_path: Path) -> None:
    jobs = Jobs(history=history(tmp_path))

    def work(job: Any) -> dict[str, Any]:
        job.detail = {"step": "epoch", "curve": list(range(5000))}
        return {"model_id": 3, "path": "C:/P/models/m.pt", "boxes": [[1, 2, 3, 4]] * 1000, "ok": True}

    wait(jobs, jobs.start("export", "C:/P", work).id)
    text = history(tmp_path).read_text(encoding="utf-8")
    assert len(text) < 4000
    saved = json.loads(text)["jobs"][0]
    assert saved["result_ref"] == {"model_id": 3, "path": "C:/P/models/m.pt"}
    assert saved["detail"] == {}


def test_without_a_history_file_nothing_is_written(tmp_path: Path) -> None:
    jobs = Jobs()
    wait(jobs, jobs.start("train", "C:/P", lambda j: None).id)
    assert jobs.list({})["jobs"][0]["status"] == "completed"
    assert not list(tmp_path.rglob("*"))
