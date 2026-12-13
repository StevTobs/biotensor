"""BT-04.01.06 Recent Projects: order, limit, availability, damaged file, privacy."""
from __future__ import annotations

import json
import shutil
import sys
import threading
from pathlib import Path

import pytest

from bt_forge_host.project_service import ProjectService
from bt_forge_host.recent_projects import FILE_NAME, MAX_ENTRIES, RecentProjects
from bt_forge_host.rpc import INVALID_PARAMS, RpcError

from .test_project_service import DiskUsage, err, status


def service(tmp_path: Path) -> ProjectService:
    return ProjectService("0.1.0", lambda: status(), disk_usage=lambda _p: DiskUsage(10**12, 0, 10**12),
                          recent=RecentProjects(tmp_path / "profile"))


def make(svc: ProjectService, parent: Path, name: str) -> str:
    parent.mkdir(exist_ok=True)
    return svc.create({"name": name, "task": "detection", "location": str(parent)})["path"]


def names(svc: ProjectService) -> list[str]:
    return [p["name"] for p in svc.recent_list({})["projects"]]


def test_opened_projects_are_listed_newest_first_without_duplicates(tmp_path):
    svc = service(tmp_path)
    a, b = make(svc, tmp_path / "w", "A"), make(svc, tmp_path / "w", "B")
    assert names(svc) == []  # created but not opened yet
    svc.open({"path": a})
    svc.open({"path": b})
    svc.open({"path": a})
    entries = svc.recent_list({})["projects"]
    assert [e["name"] for e in entries] == ["A", "B"]
    assert entries[0]["is_open"] is True and entries[1]["is_open"] is False
    assert entries[0]["available"] is True and entries[0]["task"] == "detection"
    assert entries[0]["opened_at"].endswith("Z") and entries[0]["path"] == a


def test_same_folder_written_differently_counts_once(tmp_path):
    svc = service(tmp_path)
    a = make(svc, tmp_path / "w", "Alpha")
    svc.open({"path": a})
    svc.close({})
    variant = a.upper() if sys.platform == "win32" else str(Path(a).parent / "." / "Alpha")
    svc.open({"path": variant})
    assert len(svc.recent_list({})["projects"]) == 1


def test_list_is_limited(tmp_path):
    svc = service(tmp_path)
    for i in range(MAX_ENTRIES + 3):
        svc.open({"path": make(svc, tmp_path / "w", f"P{i}")})
    got = names(svc)
    assert len(got) == MAX_ENTRIES and got[0] == f"P{MAX_ENTRIES + 2}" and "P0" not in got


def test_moved_or_deleted_project_is_marked_unavailable_and_can_be_forgotten(tmp_path):
    svc = service(tmp_path)
    a, b = make(svc, tmp_path / "w", "Gone"), make(svc, tmp_path / "w", "Here")
    svc.open({"path": a})
    svc.open({"path": b})
    svc.close({})
    shutil.rmtree(a)
    entries = {e["name"]: e for e in svc.recent_list({})["projects"]}
    assert entries["Gone"]["available"] is False and entries["Here"]["available"] is True
    assert svc.forget_recent({"path": a}) == {"removed": True}
    assert names(svc) == ["Here"]
    assert svc.forget_recent({"path": a}) == {"removed": False}


def test_forgetting_does_not_touch_the_project(tmp_path):
    svc = service(tmp_path)
    a = make(svc, tmp_path / "w", "Keep")
    svc.open({"path": a})
    svc.close({})
    svc.forget_recent({"path": a})
    assert (Path(a) / "project.db").is_file()


def test_name_is_updated_when_reopened(tmp_path):
    svc = service(tmp_path)
    a = make(svc, tmp_path / "w", "Old")
    svc.open({"path": a})
    svc.close({})
    import sqlite3

    conn = sqlite3.connect(Path(a) / "project.db")
    conn.execute("UPDATE project SET name = 'Renamed'")
    conn.commit()
    conn.close()
    svc.open({"path": a})
    assert names(svc) == ["Renamed"]


def test_failed_open_is_not_recorded(tmp_path):
    svc = service(tmp_path)
    (tmp_path / "photos").mkdir()
    with pytest.raises(RpcError):
        svc.open({"path": str(tmp_path / "photos")})
    assert names(svc) == []


@pytest.mark.parametrize("content", ["{not json", "[]", '{"version": 99, "projects": []}',
                                     '{"version": 1, "projects": "x"}', "x" * 300_000])
def test_damaged_list_is_set_aside_and_starts_empty(tmp_path, content):
    svc = service(tmp_path)
    profile = tmp_path / "profile"
    profile.mkdir()
    (profile / FILE_NAME).write_text(content, "utf-8")
    assert names(svc) == []
    assert (profile / "recent-projects.damaged.json").exists()
    svc.open({"path": make(svc, tmp_path / "w", "After")})
    assert names(svc) == ["After"]


def test_bad_entries_are_skipped(tmp_path):
    svc = service(tmp_path)
    profile = tmp_path / "profile"
    profile.mkdir()
    good = make(svc, tmp_path / "w", "Good")
    (profile / FILE_NAME).write_text(json.dumps({"version": 1, "projects": [
        {"path": "relative/x", "name": "Rel", "task": "detection", "opened_at": "2026-12-14T00:00:00Z"},
        {"path": good, "name": 5, "task": "detection", "opened_at": "x"},
        "nonsense",
        {"path": good, "name": "Good", "task": "detection", "opened_at": "2026-12-14T00:00:00Z"},
    ]}), "utf-8")
    assert names(svc) == ["Good"]


def test_file_holds_only_path_name_task_and_time(tmp_path):
    svc = service(tmp_path)
    svc.open({"path": make(svc, tmp_path / "w", "Private")})
    data = json.loads((tmp_path / "profile" / FILE_NAME).read_text("utf-8"))
    assert data["version"] == 1
    assert set(data["projects"][0]) == {"path", "name", "task", "opened_at"}


def test_save_failure_does_not_stop_opening(tmp_path, monkeypatch):
    svc = service(tmp_path)
    a = make(svc, tmp_path / "w", "Opens")

    def broken(*_a, **_k):
        raise OSError("disk full")

    monkeypatch.setattr(RecentProjects, "_save", broken)
    assert svc.open({"path": a})["name"] == "Opens"


def test_concurrent_records_leave_a_valid_file(tmp_path):
    svc = service(tmp_path)
    recent = svc.recent
    assert recent is not None
    paths = [make(svc, tmp_path / "w", f"C{i}") for i in range(6)]
    threads = [threading.Thread(target=recent.record, args=({"path": p, "name": "x", "task": "detection"},))
               for p in paths]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    data = json.loads((tmp_path / "profile" / FILE_NAME).read_text("utf-8"))
    assert 1 <= len(data["projects"]) <= MAX_ENTRIES
    assert not list((tmp_path / "profile").glob(".recent-*.tmp"))


@pytest.mark.parametrize("params", [{}, {"path": 3}, {"path": ""}, {"path": "a\x00b"}])
def test_forget_validates_input(tmp_path, params):
    with pytest.raises(RpcError) as e:
        service(tmp_path).forget_recent(params)
    assert err(e) == INVALID_PARAMS


def test_without_a_profile_store_the_list_is_empty():
    svc = ProjectService("0.1.0", lambda: status())
    assert svc.recent_list({}) == {"projects": []}
    assert svc.forget_recent({"path": "C:\\x"}) == {"removed": False}
