"""Task 3 (BT-03.02): the Background Job Manager is `forge.app.background_jobs`, checked in the engine (samples).

Entitlements per edition come from the authoritative catalog (bt_license_server catalog/entitlements.v1.json): the
test follows the policy instead of restating it. The full job list (finished jobs included) is the manager; following
a job by id, cancelling it and the running jobs a page reconnects to are not, and stay open to every edition.
"""
from __future__ import annotations

import dataclasses
import json
from importlib import resources
from pathlib import Path

import pytest
from bt_license_client import State

from bt_forge_host.jobs import JOB_MANAGER_FEATURE, LICENSE_READ_ONLY, TASK_NOT_LICENSED, Jobs
from bt_forge_host.rpc import RpcError

from .test_project_service import status

pytest.importorskip("bt_license_server")
CATALOG = json.loads(
    (resources.files("bt_license_server") / "catalog" / "entitlements.v1.json").read_text(encoding="utf-8"))
EDITIONS = ("lite", "professional", "enterprise", "education")
UNUSABLE = (State.EXPIRED, State.NOT_ACTIVATED, State.INVALID, State.REVOKED, State.CLOCK_SUSPECT,
            State.DEVICE_CHANGED)


def entitlements(edition: str) -> dict[str, bool | int]:
    return {k: f["values"][edition] for k, f in CATALOG["features"].items() if edition in f["values"]}


def ed(edition: str, state: State = State.ACTIVE):
    return dataclasses.replace(status(state=state, entitlements=entitlements(edition)), edition=edition)


def jobs_with(st) -> Jobs:
    jobs = Jobs(license_status=lambda: st)
    job = jobs.start("train", "C:/sample-project", lambda j: {"ok": True})
    job.thread.join(5)
    return jobs


def code(fn) -> str | None:
    try:
        fn()
    except RpcError as e:
        return (e.data or {}).get("code")
    return None


def test_catalog_still_names_the_feature() -> None:
    assert JOB_MANAGER_FEATURE in CATALOG["features"]
    assert CATALOG["features"][JOB_MANAGER_FEATURE]["values"]["lite"] is False


@pytest.mark.parametrize("edition", EDITIONS)
def test_job_list_follows_the_catalog_per_edition(edition: str) -> None:
    allowed = bool(entitlements(edition).get(JOB_MANAGER_FEATURE))
    jobs = jobs_with(ed(edition))
    got = code(lambda: jobs.list({}))
    if allowed:
        assert got is None
        assert [j["kind"] for j in jobs.list({})["jobs"]] == ["train"]
    else:
        assert got == TASK_NOT_LICENSED, edition


@pytest.mark.parametrize("state", UNUSABLE)
def test_job_list_is_refused_when_the_licence_cannot_be_used(state: State) -> None:
    # even a licence whose entitlements include the manager (an expired Professional, a revoked Enterprise ...)
    st = status(state=state, entitlements=entitlements("professional"))
    assert code(lambda: jobs_with(st).list({})) == LICENSE_READ_ONLY


def test_no_licence_at_all_is_refused() -> None:
    assert code(lambda: jobs_with(None).list({})) == LICENSE_READ_ONLY


@pytest.mark.parametrize("st", [ed("lite"),
                                status(state=State.EXPIRED, entitlements=entitlements("professional"))],
                         ids=["lite", "expired"])
def test_what_is_not_the_manager_stays_open(st) -> None:
    """A page follows the job it started (its start was checked against that job's own feature), may stop it, and
    reconnects to running work such as AI engine set-up, in every edition."""
    jobs = jobs_with(st)
    running = jobs.start("ai_setup", "", lambda j: j.cancel.wait(5) or {})
    try:
        assert [j["id"] for j in jobs.list({"active": True})["jobs"]] == [running.id]
        assert jobs.get({"id": running.id})["status"] == "running"
        assert jobs.cancel({"id": running.id}) == {"cancelled": True}
    finally:
        running.cancel.set()
        running.thread.join(5)


def test_the_check_follows_the_licence_as_it_changes() -> None:
    st = {"now": ed("professional")}
    jobs = Jobs(license_status=lambda: st["now"])
    assert code(lambda: jobs.list({})) is None
    st["now"] = dataclasses.replace(st["now"], state=State.EXPIRED)
    assert code(lambda: jobs.list({})) == LICENSE_READ_ONLY
    st["now"] = ed("lite")
    assert code(lambda: jobs.list({})) == TASK_NOT_LICENSED


def test_the_host_wires_the_check(tmp_path: Path) -> None:
    """The real handler table: a build with no licence configuration refuses the manager, not the reconnect."""
    from bt_forge_host.__main__ import build_handlers
    from bt_forge_host.config import parse_config

    handlers = build_handlers(parse_config({"environment": "test", "license": {"base_url": "http://127.0.0.1:1",
                                                                           "pinned_keys": {}}}),
                              tmp_path, "0.1.0")
    assert code(lambda: handlers["job.list"]({})) == LICENSE_READ_ONLY
    assert handlers["job.list"]({"active": True}) == {"jobs": []}
