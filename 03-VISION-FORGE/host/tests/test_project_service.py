"""BT-04.01.04 Create Project: folder layout, schema, validation, licence checks and failure handling."""
from __future__ import annotations

import errno
import shutil
import sqlite3
import tempfile
import threading
from pathlib import Path

import pytest
from bt_license_client import LicenseStatus, State

from bt_forge_host import project_service as ps
from bt_forge_host.project_service import (
    ALREADY_EXISTS,
    DISK_FULL,
    INVALID_NAME,
    LICENSE_READ_ONLY,
    LOCATION_UNAVAILABLE,
    PATH_TOO_LONG,
    PROJECT_PATH_MAX,
    TASK_NOT_LICENSED,
    WRITE_FAILED,
    DiskUsage,
    ProjectService,
)
from bt_forge_host.rpc import INVALID_PARAMS, RpcError

from .conftest import PASSWORD

REFERENCE_SQL = Path(__file__).resolve().parents[3] / "00-MASTER" / "architecture" / "sql" / "forge_project.sqlite.sql"
ALL_TASKS = {"forge.task.classification": True, "forge.task.detection": True, "forge.task.segmentation": True}
NO_SEGMENTATION = {**ALL_TASKS, "forge.task.segmentation": False}


def status(state: State = State.ACTIVE, entitlements: dict[str, bool | int] | None = None) -> LicenseStatus:
    return LicenseStatus(state=state, product="vision-forge", edition="sample",
                         entitlements=ALL_TASKS if entitlements is None else entitlements)


def service(st: LicenseStatus | None = None, *, free: int = 10**12, **kw) -> ProjectService:
    current = status() if st is None else st
    return ProjectService("0.1.0", lambda: current, disk_usage=lambda _p: DiskUsage(free * 2, free, free), **kw)


def err(excinfo: pytest.ExceptionInfo[RpcError]) -> str | int:
    return (excinfo.value.data or {}).get("code", excinfo.value.code)


def leftovers(folder: Path) -> list[str]:
    return sorted(p.name for p in folder.iterdir() if p.name.endswith(".creating"))


def schema(conn: sqlite3.Connection) -> list[tuple[str, str, str]]:
    rows = conn.execute("SELECT type, name, tbl_name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
    tables = [r for r in rows]
    cols = []
    for _t, name, _tbl in tables:
        if _t == "table":
            cols += [(name, *map(str, c)) for c in conn.execute(f"PRAGMA table_info('{name}')")]
    return tables + cols  # type: ignore[return-value]


# ------------------------------------------------------------------ the Project on disk


def test_create_builds_folder_database_and_returns_summary(tmp_path):
    out = service().create({"name": "Shrimp HP ตัวอย่าง", "task": "detection", "location": str(tmp_path)})
    root = tmp_path / "Shrimp HP ตัวอย่าง"
    assert out["path"] == str(root) and out["name"] == "Shrimp HP ตัวอย่าง" and out["task"] == "detection"
    assert out["schema_version"] == 1 and len(out["id"]) == 36 and out["created_at"].endswith("Z")
    assert sorted(p.name for p in root.iterdir()) == ["exports", "images", "masks", "project.db", "runs"]
    assert leftovers(tmp_path) == []

    conn = sqlite3.connect(root / "project.db")
    meta = dict(conn.execute("SELECT key, value FROM meta"))
    assert meta == {"format": "biotensor-forge-project", "schema_version": "1", "project_id": out["id"],
                    "created_with_app_version": "0.1.0"}
    assert conn.execute("SELECT id, name, task, created_at, updated_at FROM project").fetchall() == [
        (out["id"], "Shrimp HP ตัวอย่าง", "detection", out["created_at"], out["created_at"])]
    assert conn.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
    assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    conn.close()


def test_migration_is_identical_to_the_approved_reference_schema(tmp_path):
    out = service().create({"name": "Schema", "task": "classification", "location": str(tmp_path)})
    created = sqlite3.connect(Path(out["path"]) / "project.db")
    reference = sqlite3.connect(":memory:")
    reference.executescript(REFERENCE_SQL.read_text("utf-8"))
    assert schema(created) == schema(reference)
    assert len([r for r in schema(created) if r[0] == "table"]) == 14
    created.close()


@pytest.mark.parametrize("task", ["classification", "detection", "instance-segmentation"])
def test_every_task_can_be_created_when_licensed(tmp_path, task):
    out = service().create({"name": f"P {task}", "task": task, "location": str(tmp_path)})
    conn = sqlite3.connect(Path(out["path"]) / "project.db")
    assert conn.execute("SELECT task FROM project").fetchone()[0] == task
    conn.close()


def test_name_is_trimmed_and_normalised(tmp_path):
    decomposed = "Sara\u0301"  # "Sará" written as two code points
    out = service().create({"name": f"  {decomposed}  ", "task": "detection", "location": str(tmp_path)})
    assert out["name"] == "Sar\u00e1" and Path(out["path"]).name == "Sar\u00e1"


# ------------------------------------------------------------------ invalid input


@pytest.mark.parametrize(("name", "reason"), [
    ("", "empty"), ("   ", "empty"), ("x" * 81, "too_long"), ("a/b", "forbidden_character"),
    ("a\\b", "forbidden_character"), ("a:b", "forbidden_character"), ("what?", "forbidden_character"),
    ("tab\there", "forbidden_character"), ("dots.", "trailing_dot"), ("..", "trailing_dot"),
    ("CON", "reserved"), ("nul.txt", "reserved"), ("com1", "reserved"), ("LPT9", "reserved"),
])
def test_invalid_names_are_refused_with_a_reason(tmp_path, name, reason):
    with pytest.raises(RpcError) as e:
        service().create({"name": name, "task": "detection", "location": str(tmp_path)})
    assert err(e) == INVALID_NAME and e.value.data["reason"] == reason
    assert list(tmp_path.iterdir()) == []


@pytest.fixture
def short_root():
    """A folder with a short path the test controls.

    tmp_path's length depends on the machine (user name, pytest counter): about 100 characters on a GitHub
    Windows runner, so tmp_path + an 80-character name passes the 180-character limit there but not here.
    """
    root = Path(tempfile.mkdtemp(prefix="bt-"))
    yield root
    shutil.rmtree(root, ignore_errors=True)


def location_of_length(root: Path, length: int) -> Path:
    """A folder under root whose path is exactly `length` characters long."""
    pad = length - len(str(root)) - 1
    assert pad >= 1, f"temp folder path too long for this test: {root}"
    folder = root / ("p" * pad)
    folder.mkdir()
    assert len(str(folder)) == length
    return folder


def test_eighty_characters_is_allowed(short_root):
    name = "x" * 80
    at_limit = location_of_length(short_root, PROJECT_PATH_MAX - len(name) - 1)
    out = service().create({"name": name, "task": "detection", "location": str(at_limit)})
    assert out["name"] == name
    assert len(out["path"]) == PROJECT_PATH_MAX  # the limit itself is allowed


def test_one_character_past_the_path_limit_is_refused(short_root):
    name = "x" * 80
    over = location_of_length(short_root, PROJECT_PATH_MAX - len(name))
    with pytest.raises(RpcError) as e:
        service().create({"name": name, "task": "detection", "location": str(over)})
    assert err(e) == PATH_TOO_LONG
    assert list(over.iterdir()) == []


@pytest.mark.parametrize("params", [
    {"name": "A", "task": "segmentation", "location": "."},
    {"name": "A", "task": None, "location": "."},
    {"name": 5, "task": "detection", "location": "."},
    {"name": "A", "task": "detection"},
    {"name": "A", "task": "detection", "location": "relative/folder"},
    {"name": "A", "task": "detection", "location": "C:\\bad\x00path"},
    {"name": "A", "task": "detection", "location": "x" * 2000},
])
def test_malformed_parameters_are_invalid_params(tmp_path, params):
    if params.get("location") == ".":
        params = {**params, "location": str(tmp_path)}
    with pytest.raises(RpcError) as e:
        service().create(params)
    assert err(e) == INVALID_PARAMS


def test_missing_location_is_reported(tmp_path):
    with pytest.raises(RpcError) as e:
        service().create({"name": "A", "task": "detection", "location": str(tmp_path / "gone")})
    assert err(e) == LOCATION_UNAVAILABLE and e.value.data["reason"] == "missing"


def test_location_that_is_a_file_is_reported(tmp_path):
    (tmp_path / "file.txt").write_text("x")
    with pytest.raises(RpcError) as e:
        service().create({"name": "A", "task": "detection", "location": str(tmp_path / "file.txt")})
    assert err(e) == LOCATION_UNAVAILABLE


def test_existing_folder_or_file_is_never_overwritten(tmp_path):
    (tmp_path / "Taken").mkdir()
    (tmp_path / "Taken" / "keep.txt").write_text("customer file")
    (tmp_path / "AFile").write_text("x")
    names = ["Taken", "AFile"]
    if (tmp_path / "TAKEN").exists():  # case-insensitive file system (Windows, macOS): same folder
        names.append("taken")
    for name in names:
        with pytest.raises(RpcError) as e:
            service().create({"name": name, "task": "detection", "location": str(tmp_path)})
        assert err(e) == ALREADY_EXISTS
    assert (tmp_path / "Taken" / "keep.txt").read_text() == "customer file"
    assert leftovers(tmp_path) == []


def test_same_name_twice_creates_once(tmp_path):
    svc = service()
    svc.create({"name": "Twice", "task": "detection", "location": str(tmp_path)})
    with pytest.raises(RpcError) as e:
        svc.create({"name": "Twice", "task": "detection", "location": str(tmp_path)})
    assert err(e) == ALREADY_EXISTS


def test_two_creations_racing_for_one_name_give_one_project(tmp_path):
    svc = service()
    results: list[str] = []
    barrier = threading.Barrier(4)

    def worker() -> None:
        barrier.wait()
        try:
            svc.create({"name": "Race", "task": "detection", "location": str(tmp_path)})
            results.append("ok")
        except RpcError as exc:
            results.append(exc.data["code"])

    threads = [threading.Thread(target=worker) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert results.count("ok") == 1 and results.count(ALREADY_EXISTS) == 3
    assert leftovers(tmp_path) == [] and sorted(p.name for p in tmp_path.iterdir()) == ["Race"]


def test_path_too_long_is_refused(tmp_path):
    deep = tmp_path / ("d" * 60) / ("e" * 60)
    deep.mkdir(parents=True)
    with pytest.raises(RpcError) as e:
        service().create({"name": "n" * 70, "task": "detection", "location": str(deep)})
    assert err(e) == PATH_TOO_LONG


# ------------------------------------------------------------------ licence


def test_task_missing_from_licence_is_refused(tmp_path):
    with pytest.raises(RpcError) as e:
        service(status(entitlements=NO_SEGMENTATION)).create(
            {"name": "Seg", "task": "instance-segmentation", "location": str(tmp_path)})
    assert err(e) == TASK_NOT_LICENSED and e.value.data["feature"] == "forge.task.segmentation"
    assert list(tmp_path.iterdir()) == []


def test_grace_period_still_creates(tmp_path):
    assert service(status(State.GRACE)).create({"name": "G", "task": "detection", "location": str(tmp_path)})


@pytest.mark.parametrize("state", [State.EXPIRED, State.REVOKED, State.INVALID, State.CLOCK_SUSPECT,
                                   State.DEVICE_CHANGED, State.NOT_ACTIVATED])
def test_read_only_or_unusable_licence_cannot_create(tmp_path, state):
    with pytest.raises(RpcError) as e:
        service(status(state)).create({"name": "No", "task": "detection", "location": str(tmp_path)})
    assert err(e) == LICENSE_READ_ONLY and e.value.data["state"] == state.value
    assert list(tmp_path.iterdir()) == []


def test_build_without_licence_configuration_cannot_create(tmp_path):
    svc = ProjectService("0.1.0", lambda: None)
    with pytest.raises(RpcError) as e:
        svc.create({"name": "No", "task": "detection", "location": str(tmp_path)})
    assert err(e) == LICENSE_READ_ONLY


def test_lite_trial_from_the_real_licence_server(tmp_path, accounts, computer):
    """End to end with the License Server app: Lite creates detection, not segmentation (catalog D-09)."""
    pc = computer()
    lic = pc.service()
    lic.sign_in({"email": accounts.register(), "password": PASSWORD})
    lic.start_trial({})
    svc = ProjectService("0.1.0", lic.current_status)
    assert svc.create({"name": "Lite det", "task": "detection", "location": str(tmp_path)})
    with pytest.raises(RpcError) as e:
        svc.create({"name": "Lite seg", "task": "instance-segmentation", "location": str(tmp_path)})
    assert err(e) == TASK_NOT_LICENSED


# ------------------------------------------------------------------ disk and write failures


def test_low_disk_space_is_refused_before_writing(tmp_path):
    with pytest.raises(RpcError) as e:
        service(free=10 * 1024 * 1024).create({"name": "Full", "task": "detection", "location": str(tmp_path)})
    assert err(e) == DISK_FULL and e.value.data["required"] == ps.MIN_FREE_BYTES
    assert list(tmp_path.iterdir()) == []


def test_disk_filling_up_during_creation_leaves_nothing_behind(tmp_path, monkeypatch):
    def full(*_a, **_k):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(ProjectService, "_write_database", full)
    with pytest.raises(RpcError) as e:
        service().create({"name": "Full", "task": "detection", "location": str(tmp_path)})
    assert err(e) == DISK_FULL
    assert list(tmp_path.iterdir()) == []


def test_database_error_leaves_nothing_behind(tmp_path, monkeypatch):
    monkeypatch.setattr(ps, "migration_sql", lambda _v: "CREATE TABLE broken (;")
    with pytest.raises(RpcError) as e:
        service().create({"name": "Broken", "task": "detection", "location": str(tmp_path)})
    assert err(e) == WRITE_FAILED
    assert list(tmp_path.iterdir()) == []


def test_no_permission_to_write_is_reported(tmp_path, monkeypatch):
    real_mkdir = Path.mkdir

    def denied(self, *a, **k):
        if self.name.endswith(".creating"):
            raise PermissionError(errno.EACCES, "Access is denied")
        return real_mkdir(self, *a, **k)

    monkeypatch.setattr(Path, "mkdir", denied)
    with pytest.raises(RpcError) as e:
        service().create({"name": "Denied", "task": "detection", "location": str(tmp_path)})
    assert err(e) == LOCATION_UNAVAILABLE and e.value.data["reason"] == "permission"


def test_unreadable_disk_usage_is_reported(tmp_path):
    def broken(_p):
        raise OSError("device not ready")

    svc = ProjectService("0.1.0", lambda: status(), disk_usage=broken)
    with pytest.raises(RpcError) as e:
        svc.create({"name": "X", "task": "detection", "location": str(tmp_path)})
    assert err(e) == LOCATION_UNAVAILABLE


def test_project_creation_is_registered_as_an_rpc_method():
    assert list(service().handlers()) == ["project.create", "project.open", "project.close", "project.current",
                                         "project.recent", "project.forgetRecent", "project.settings", "project.update",
                                         "project.rollbackUpgrade"]
