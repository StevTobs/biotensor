"""BT-04.01.05 Open Project: format and integrity checks, schema versions, read-only rules, single-writer lock."""
from __future__ import annotations

import json
import os
import platform
import sqlite3
import stat
import subprocess
import sys
from pathlib import Path

import pytest
from bt_license_client import State

from bt_forge_host.project_lock import LOCK_NAME, ProjectLock, pid_alive
from bt_forge_host.project_service import (
    DAMAGED,
    IN_USE,
    LICENSE_READ_ONLY,
    LOCATION_UNAVAILABLE,
    NOT_A_PROJECT,
)
from bt_forge_host.rpc import INVALID_PARAMS, RpcError

from .test_project_service import NO_SEGMENTATION, err, service, status


def make(tmp_path: Path, name: str = "Sample", task: str = "detection") -> Path:
    return Path(service().create({"name": name, "task": task, "location": str(tmp_path)})["path"])


def lock_info(folder: Path) -> dict:
    return json.loads((folder / LOCK_NAME).read_text("utf-8"))


# ------------------------------------------------------------------ opening


def test_open_returns_project_and_takes_the_lock(tmp_path):
    folder = make(tmp_path)
    svc = service()
    out = svc.open({"path": str(folder)})
    assert out["name"] == "Sample" and out["task"] == "detection" and out["path"] == str(folder)
    assert out["read_only"] is False and out["read_only_reason"] is None and out["task_included"] is True
    assert out["schema_version"] == 1 and out["created_with_app_version"] == "0.1.0"
    assert lock_info(folder)["pid"] == os.getpid() and lock_info(folder)["host"] == (platform.node() or "unknown")
    assert svc.current({}) == out


def test_close_releases_lock_and_current_is_empty(tmp_path):
    folder = make(tmp_path)
    svc = service()
    svc.open({"path": str(folder)})
    assert svc.close({}) == {"open": False}
    assert not (folder / LOCK_NAME).exists() and svc.current({}) is None
    assert svc.close({}) == {"open": False}  # closing twice is harmless


def test_opening_another_project_closes_the_first(tmp_path):
    a, b = make(tmp_path, "A"), make(tmp_path, "B")
    svc = service()
    svc.open({"path": str(a)})
    assert svc.open({"path": str(b)})["name"] == "B"
    assert not (a / LOCK_NAME).exists() and (b / LOCK_NAME).exists()


def test_opening_the_same_project_twice_is_harmless(tmp_path):
    folder = make(tmp_path)
    svc = service()
    first = svc.open({"path": str(folder)})
    assert svc.open({"path": str(folder)}) == first and (folder / LOCK_NAME).exists()


def test_open_project_can_be_written_with_foreign_keys(tmp_path):
    folder = make(tmp_path)
    svc = service()
    svc.open({"path": str(folder)})
    conn = svc._open.conn  # type: ignore[union-attr]
    assert conn.execute("PRAGMA foreign_keys").fetchone()[0] == 1
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("INSERT INTO image (source_id, path, sha256, width, height, created_at) "
                     "VALUES (999, 'x', 'y', 1, 1, 'now')")


def test_task_missing_from_licence_still_opens_and_says_so(tmp_path):
    folder = make(tmp_path, task="instance-segmentation")
    out = service(status(entitlements=NO_SEGMENTATION)).open({"path": str(folder)})
    assert out["read_only"] is False and out["task_included"] is False


# ------------------------------------------------------------------ read-only


def test_expired_licence_opens_read_only_without_lock(tmp_path):
    folder = make(tmp_path)
    svc = service(status(State.EXPIRED))
    out = svc.open({"path": str(folder)})
    assert out["read_only"] is True and out["read_only_reason"] == "licence"
    assert not (folder / LOCK_NAME).exists()
    with pytest.raises(sqlite3.OperationalError):
        svc._open.conn.execute("UPDATE project SET name = 'changed'")  # type: ignore[union-attr]


@pytest.mark.parametrize("state", [State.REVOKED, State.INVALID, State.CLOCK_SUSPECT, State.DEVICE_CHANGED,
                                   State.NOT_ACTIVATED])
def test_unusable_licence_cannot_open(tmp_path, state):
    folder = make(tmp_path)
    with pytest.raises(RpcError) as e:
        service(status(state)).open({"path": str(folder)})
    assert err(e) == LICENSE_READ_ONLY and not (folder / LOCK_NAME).exists()


def test_project_from_a_newer_app_opens_read_only(tmp_path):
    folder = make(tmp_path)
    conn = sqlite3.connect(folder / "project.db")
    conn.execute("UPDATE meta SET value = '7' WHERE key = 'schema_version'")
    conn.execute("CREATE TABLE future_feature (x)")
    conn.commit()
    conn.close()
    out = service().open({"path": str(folder)})
    assert out["read_only"] is True and out["read_only_reason"] == "newer_schema" and out["schema_version"] == 7
    assert not (folder / LOCK_NAME).exists()


@pytest.mark.skipif(sys.platform != "win32", reason="Windows read-only folder attribute")
def test_folder_that_cannot_be_written_opens_read_only(tmp_path, monkeypatch):
    folder = make(tmp_path)

    def denied(self):
        raise PermissionError("Access is denied")

    monkeypatch.setattr(ProjectLock, "acquire", denied)
    out = service().open({"path": str(folder)})
    assert out["read_only"] is True and out["read_only_reason"] == "folder_read_only"


def test_read_only_database_file_still_opens(tmp_path):
    folder = make(tmp_path)
    db = folder / "project.db"
    os.chmod(db, stat.S_IREAD)
    try:
        out = service(status(State.EXPIRED)).open({"path": str(folder)})
        assert out["read_only"] is True and out["name"] == "Sample"
    finally:
        os.chmod(db, stat.S_IREAD | stat.S_IWRITE)


# ------------------------------------------------------------------ not a project / damaged


def test_missing_folder(tmp_path):
    with pytest.raises(RpcError) as e:
        service().open({"path": str(tmp_path / "gone")})
    assert err(e) == LOCATION_UNAVAILABLE


def test_folder_without_project_db(tmp_path):
    (tmp_path / "photos").mkdir()
    with pytest.raises(RpcError) as e:
        service().open({"path": str(tmp_path / "photos")})
    assert err(e) == NOT_A_PROJECT and e.value.data["reason"] == "no_database"


def test_project_db_that_is_not_sqlite(tmp_path):
    folder = make(tmp_path)
    (folder / "project.db").write_bytes(b"this is a text file, not a database" * 10)
    for extra in ("-wal", "-shm"):
        (folder / f"project.db{extra}").unlink(missing_ok=True)
    with pytest.raises(RpcError) as e:
        service().open({"path": str(folder)})
    assert err(e) in (NOT_A_PROJECT, DAMAGED)
    assert not (folder / LOCK_NAME).exists()


def test_sqlite_file_from_another_program(tmp_path):
    other = tmp_path / "Other"
    other.mkdir()
    sqlite3.connect(other / "project.db").execute("CREATE TABLE notes (x)").connection.close()
    with pytest.raises(RpcError) as e:
        service().open({"path": str(other)})
    assert err(e) == NOT_A_PROJECT and e.value.data["reason"] == "format"


@pytest.mark.parametrize("sql", [
    "UPDATE meta SET value = 'something-else' WHERE key = 'format'",
    "UPDATE meta SET value = 'abc' WHERE key = 'schema_version'",
    "UPDATE meta SET value = '0' WHERE key = 'schema_version'",
    "DELETE FROM project",
    "UPDATE meta SET value = 'another-id' WHERE key = 'project_id'",
])
def test_inconsistent_metadata_is_refused(tmp_path, sql):
    folder = make(tmp_path)
    conn = sqlite3.connect(folder / "project.db")
    conn.execute(sql)
    conn.commit()
    conn.close()
    with pytest.raises(RpcError) as e:
        service().open({"path": str(folder)})
    assert err(e) in (NOT_A_PROJECT, DAMAGED)
    assert not (folder / LOCK_NAME).exists()


def test_corrupted_pages_are_reported_as_damaged(tmp_path):
    folder = make(tmp_path)
    db = folder / "project.db"
    conn = sqlite3.connect(db)
    conn.execute("PRAGMA journal_mode = DELETE")
    conn.close()
    data = bytearray(db.read_bytes())
    page = 4096
    for i in range(page * 2, min(len(data), page * 6)):
        data[i] = 0x5A  # overwrite table pages, keep the header
    db.write_bytes(bytes(data))
    with pytest.raises(RpcError) as e:
        service().open({"path": str(folder)})
    assert err(e) in (DAMAGED, NOT_A_PROJECT)


@pytest.mark.parametrize("params", [{}, {"path": 5}, {"path": ""}, {"path": "relative"}, {"path": "C:\\a\x00b"}])
def test_malformed_parameters(params):
    with pytest.raises(RpcError) as e:
        service().open(params)
    assert err(e) == INVALID_PARAMS


# ------------------------------------------------------------------ lock between programs


def test_project_open_in_another_live_program_is_refused(tmp_path):
    folder = make(tmp_path)
    other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    try:
        (folder / LOCK_NAME).write_text(json.dumps({"pid": other.pid, "host": platform.node() or "unknown",
                                                    "opened_at": "2026-12-13T00:00:00+00:00"}))
        with pytest.raises(RpcError) as e:
            service().open({"path": str(folder)})
        assert err(e) == IN_USE and e.value.data["same_computer"] is True
        assert lock_info(folder)["pid"] == other.pid  # the other program's lock is untouched
    finally:
        other.kill()
        other.wait()


def test_lock_left_by_a_crashed_program_is_taken_over(tmp_path):
    folder = make(tmp_path)
    ended = subprocess.Popen([sys.executable, "-c", "pass"])
    ended.wait()
    (folder / LOCK_NAME).write_text(json.dumps({"pid": ended.pid, "host": platform.node() or "unknown",
                                                "opened_at": "2026-12-13T00:00:00+00:00"}))
    out = service().open({"path": str(folder)})
    assert out["read_only"] is False and lock_info(folder)["pid"] == os.getpid()


def test_lock_from_another_computer_is_respected(tmp_path):
    folder = make(tmp_path)
    (folder / LOCK_NAME).write_text(json.dumps({"pid": 1234, "host": "OTHER-PC-SAMPLE",
                                                "opened_at": "2026-12-13T00:00:00+00:00"}))
    with pytest.raises(RpcError) as e:
        service().open({"path": str(folder)})
    assert err(e) == IN_USE and e.value.data["same_computer"] is False


def test_unreadable_old_lock_is_taken_over(tmp_path):
    folder = make(tmp_path)
    lock = folder / LOCK_NAME
    lock.write_text("{broken")
    os.utime(lock, (1_000_000_000, 1_000_000_000))
    assert service().open({"path": str(folder)})["read_only"] is False


def test_two_services_on_one_project_only_one_writes(tmp_path):
    folder = make(tmp_path)
    first, second = service(), service()
    first.open({"path": str(folder)})
    with pytest.raises(RpcError) as e:  # same process id, but the lock is held by the first service
        second.open({"path": str(folder)})
    assert err(e) == IN_USE


def test_pid_alive():
    assert pid_alive(os.getpid())
    assert not pid_alive(0) and not pid_alive(-5)
    ended = subprocess.Popen([sys.executable, "-c", "pass"])
    ended.wait()
    assert not pid_alive(ended.pid)


def test_shutdown_releases_the_lock(tmp_path):
    folder = make(tmp_path)
    svc = service()
    svc.open({"path": str(folder)})
    svc.shutdown()
    assert not (folder / LOCK_NAME).exists()


def test_engine_process_without_licence_refuses_and_exits_cleanly(tmp_path):
    """The real host process over JSON-RPC, then stdin closed (what the desktop app does on quit).
    Lock release on quit with a licensed engine is covered by the desktop E2E test."""
    folder = make(tmp_path)
    config = tmp_path / "forge.config.json"
    config.write_text(json.dumps({"environment": "test",
                                  "license": {"base_url": "http://127.0.0.1:1", "pinned_keys": {}}}))
    proc = subprocess.Popen([sys.executable, "-m", "bt_forge_host", "--config", str(config), "--data-dir",  # noqa: S603
                             str(tmp_path / "data"), "--app-version", "0.1.0"],
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    line = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "project.open", "params": {"path": str(folder)}})
    out, _err = proc.communicate(line + "\n", timeout=60)
    reply = json.loads(out.splitlines()[0])
    # No licence configuration in this build: refused before any lock is taken
    assert reply["error"]["data"]["code"] == LICENSE_READ_ONLY
    assert proc.returncode == 0 and not (folder / LOCK_NAME).exists()
