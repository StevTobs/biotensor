"""BT-04.01.13 Background Job Manager: listing, cancel, finished timestamps."""
from __future__ import annotations

import threading
import time

import pytest

from bt_forge_host.jobs import KEEP_FINISHED, JobFailed, Jobs
from bt_forge_host.rpc import RpcError


def wait(jobs: Jobs, job_id: str, timeout: float = 5.0) -> dict:
    end = time.time() + timeout
    while time.time() < end:
        info = jobs.get({"id": job_id})
        if info["status"] != "running":
            return info
        time.sleep(0.01)
    raise AssertionError("job did not finish")


def test_list_is_newest_first_without_results() -> None:
    jobs = Jobs()
    a = jobs.start("import", "p", lambda j: {"big": "x" * 1000})
    wait(jobs, a.id)
    time.sleep(0.01)
    gate = threading.Event()
    b = jobs.start("train", "p", lambda j: gate.wait(5))
    listed = jobs.list({})["jobs"]
    assert [j["id"] for j in listed] == [b.id, a.id]
    assert all("result" not in j for j in listed)
    assert listed[1]["finished_at"] >= listed[1]["started_at"]
    assert listed[0]["finished_at"] is None
    assert [j["id"] for j in jobs.list({"active": True})["jobs"]] == [b.id]
    gate.set()
    wait(jobs, b.id)
    assert jobs.list({"active": True})["jobs"] == []


@pytest.mark.parametrize("params", [{"active": "yes"}, {"project": "/x"}, {"active": 1}])
def test_list_rejects_unknown_or_bad_params(params: dict) -> None:
    with pytest.raises(RpcError):
        Jobs().list(params)


def test_cancel_running_job_and_finished_job_is_a_no_op() -> None:
    jobs = Jobs()

    def work(job):
        job.cancel.wait(5)
        return None

    j = jobs.start("export", "p", work)
    assert jobs.cancel({"id": j.id}) == {"cancelled": True}
    assert wait(jobs, j.id)["status"] == "cancelled"
    assert jobs.cancel({"id": j.id}) == {"cancelled": False}


def test_failed_job_keeps_error_and_finish_time() -> None:
    jobs = Jobs()

    def boom(job):
        raise JobFailed("BT-ENG-2302", "no space")

    info = wait(jobs, jobs.start("backup", "p", boom).id)
    assert info["status"] == "failed" and info["error"]["code"] == "BT-ENG-2302"
    assert info["finished_at"] is not None


def test_unknown_job_cancel_is_an_error() -> None:
    with pytest.raises(RpcError):
        Jobs().cancel({"id": "nope"})


def test_finished_jobs_are_trimmed_but_running_kept() -> None:
    jobs = Jobs()
    gate = threading.Event()
    keep = jobs.start("train", "p", lambda j: gate.wait(5))
    for _ in range(KEEP_FINISHED + 5):
        wait(jobs, jobs.start("predict", "p", lambda j: 1).id)
    jobs.start("predict", "p", lambda j: 1)
    ids = [j["id"] for j in jobs.list({})["jobs"]]
    assert keep.id in ids
    assert len(ids) <= KEEP_FINISHED + 2
    gate.set()


def test_handlers_expose_list() -> None:
    assert set(Jobs().handlers()) == {"job.get", "job.list", "job.cancel"}
