"""Opt-in telemetry (BT-06.01.14): server endpoint, aggregates, privacy, client SDK. SAMPLE data only."""
from __future__ import annotations

import uuid

import httpx
import pytest
from sqlalchemy import inspect, select

from bt_license_client.telemetry import EVENTS as CLIENT_EVENTS
from bt_license_client.telemetry import Telemetry, dataset_bucket
from bt_license_server.models import TelemetryDaily, TelemetryInstall
from bt_license_server.services import privacy
from bt_license_server.services.telemetry import EVENTS as SERVER_EVENTS

URL = "/v1/telemetry"


def _batch(**over):
    return {"schema_version": 1, "install_id": str(uuid.uuid4()), "product": "vision-forge", "app_version": "1.0.0",
            "os": "windows", "events": [{"name": "app_started"}, {"name": "export", "value": "onnx", "count": 2}], **over}


def test_client_and_server_allow_the_same_events():
    assert CLIENT_EVENTS == SERVER_EVENTS


def test_accepts_and_aggregates(api):
    a, b = _batch(), _batch()
    for body in (a, a, b):
        r = api.c.post(URL, json=body)
        assert r.status_code == 202 and r.json() == {"accepted": 3}
    with api.ctx.db.session() as s:
        rows = {(r.event, r.value): r.count for r in s.execute(select(TelemetryDaily)).scalars()}
        installs = s.execute(select(TelemetryInstall)).scalars().all()
    assert rows == {("app_started", ""): 3, ("export", "onnx"): 6}
    assert len(installs) == 2  # two installations; the same one twice counts once
    assert a["install_id"] not in str([i.install_hash for i in installs])  # only a per-day hash is kept


def test_nothing_identifying_is_stored(api):
    """No column can hold an IP, account, install id, path, file or class name (THREAT_MODEL T6)."""
    for table in ("telemetry_daily", "telemetry_installs"):
        cols = {c["name"] for c in inspect(api.ctx.db.engine).get_columns(table)}
        assert not cols & {"ip", "user_id", "install_id", "email", "path", "file_name", "class_name", "organization_id"}


@pytest.mark.parametrize("bad", [
    {"events": [{"name": "export", "value": "C:/Users/sample/dataset/img_001.jpg"}]},  # a path
    {"events": [{"name": "export", "value": "pcb_defect"}]},                          # a class-like name
    {"events": [{"name": "dataset_imported", "value": "1234"}]},                      # exact size instead of bucket
    {"events": [{"name": "error", "value": "Traceback in C:/x"}]},
    {"events": [{"name": "custom_event"}]},
    {"events": [{"name": "app_started", "class_names": ["cat"]}]},
    {"events": [{"name": "app_started", "count": 0}]},
    {"events": []},
    {"events": [{"name": "app_started"}] * 51},
    {"image": "iVBORw0KGgo="},
    {"install_id": "my-pc-name"},
    {"app_version": "1.0"},
    {"os": "macos"},
    {"product": "tgts"},
])
def test_refuses_anything_outside_the_allow_list(api, bad):
    assert api.c.post(URL, json=_batch(**bad)).status_code == 400
    with api.ctx.db.session() as s:
        assert s.execute(select(TelemetryDaily)).first() is None


def test_error_codes_and_buckets(api):
    r = api.c.post(URL, json=_batch(events=[{"name": "error", "value": "BT-FRG-1001"},
                                            {"name": "dataset_imported", "value": dataset_bucket(250)}]))
    assert r.status_code == 202
    assert dataset_bucket(5) == "1-99" and dataset_bucket(10000) == "10000+"


def test_not_multipart_and_size_limited(api):
    r = api.c.post(URL, files={"file": ("img.jpg", b"\xff\xd8\xff" + b"0" * 100, "image/jpeg")})
    assert r.status_code in (400, 415, 422)
    big = _batch(events=[{"name": "app_started"}] * 50)
    big["padding"] = "x" * 70_000
    assert api.c.post(URL, json=big).status_code == 400


def test_rate_limited(api):
    for _ in range(120):
        assert api.c.post(URL, json=_batch()).status_code == 202
    assert api.c.post(URL, json=_batch()).status_code == 429


def test_admin_summary_and_access(api):
    for _ in range(3):
        api.c.post(URL, json=_batch())
    api.c.post(URL, json=_batch(product="vision-runtime", events=[{"name": "inference_session", "value": "gpu"}]))
    assert api.c.get("/v1/admin/telemetry").status_code == 401
    api.admin_login("bt_sales")
    d = api.c.get("/v1/admin/telemetry").json()
    assert d["active_installs"][-1]["installs"] == 4 and len(d["active_installs"]) == 30
    assert {"event": "export", "value": "onnx", "count": 6} in d["by_event"]
    assert d["app_starts_by_version"] == [{"product": "vision-forge", "app_version": "1.0.0", "os": "windows", "count": 3}]
    rt = api.c.get("/v1/admin/telemetry", params={"product": "vision-runtime"}).json()
    assert rt["by_event"] == [{"event": "inference_session", "value": "gpu", "count": 1}]
    assert api.c.get("/v1/admin/telemetry", params={"from": "2026-12-10", "to": "2026-12-01"}).status_code == 400


def test_retention(api):
    api.c.post(URL, json=_batch())
    api.travel(91)
    with api.ctx.db.session() as s:
        report = privacy.run_retention(api.ctx, s)
    assert report.telemetry_installs_deleted == 1 and report.telemetry_counters_deleted == 0


# ---------------------------------------------------------------- client SDK


def test_sdk_is_off_by_default_and_sends_nothing(api, tmp_path):
    t = Telemetry(tmp_path, "http://test", product="vision-forge", app_version="1.0.0", http=api.c)
    assert t.opted_in is False
    t.track("app_started")
    assert t.flush() is True and not (tmp_path / "telemetry.json").exists()
    with api.ctx.db.session() as s:
        assert s.execute(select(TelemetryDaily)).first() is None


def test_sdk_opt_in_flush_offline_and_opt_out(api, tmp_path):
    t = Telemetry(tmp_path, "http://test", product="vision-forge", app_version="1.0.0", http=api.c)
    t.set_opt_in(True)
    first_id = t._load()["install_id"]
    t.track("app_started")
    t.track("export", "onnx", 3)
    with pytest.raises(ValueError):
        t.track("export", "my_model.onnx")
    with pytest.raises(ValueError):
        t.track("anything")

    offline = Telemetry(tmp_path, "http://127.0.0.1:9", product="vision-forge", app_version="1.0.0",
                        http=httpx.Client(base_url="http://127.0.0.1:9", timeout=0.5))
    assert offline.flush() is False and offline._load()["pending"]  # kept for the next try
    assert t.flush() is True and t._load()["pending"] == {}
    with api.ctx.db.session() as s:
        rows = {(r.event, r.value): r.count for r in s.execute(select(TelemetryDaily)).scalars()}
    assert rows == {("app_started", ""): 1, ("export", "onnx"): 3}

    t.set_opt_in(False)
    assert t._load() == {"opt_in": False}  # install id and pending counts are gone
    t.set_opt_in(True)
    assert t._load()["install_id"] != first_id


def test_contract_example_and_schema_match_the_server(api):
    import json
    from pathlib import Path

    root = Path(__file__).resolve().parents[3] / "07-SHARED" / "api-contracts"
    schema = json.loads((root / "telemetry-batch.schema.json").read_text(encoding="utf-8"))
    assert schema["properties"]["events"]["items"]["properties"]["name"]["enum"] == list(SERVER_EVENTS)
    example = json.loads((root / "examples" / "telemetry-batch.example.json").read_text(encoding="utf-8"))
    r = api.c.post(URL, json=example)
    assert r.status_code == 202, r.text


def _roundtrip(url: str) -> None:
    from sqlalchemy import text

    from bt_license_server import migrate
    from bt_license_server.db import make_engine

    migrate.upgrade(url)
    engine = make_engine(url)
    try:
        with engine.begin() as conn:
            conn.execute(text("INSERT INTO telemetry_daily (day, product, app_version, os, event, value, count) "
                              "VALUES ('2026-12-01', 'vision-forge', '1.0.0', 'windows', 'app_started', '', 1)"))
        migrate.downgrade(url, "0010")
        names = inspect(engine).get_table_names()
        assert "telemetry_daily" not in names and "telemetry_installs" not in names and "releases" in names
        migrate.upgrade(url)
        assert {"telemetry_daily", "telemetry_installs"} <= set(inspect(engine).get_table_names())
    finally:
        engine.dispose()


def test_migration_0011_upgrade_downgrade_upgrade_sqlite(tmp_path):
    _roundtrip(f"sqlite:///{(tmp_path / 'm.db').as_posix()}")


@pytest.mark.postgres
def test_migration_0011_upgrade_downgrade_upgrade_postgres():
    from bt_license_server import migrate

    from ..conftest import postgres_url, reset_postgres

    url = postgres_url()
    if not url:
        pytest.skip("BT_LICENSE_TEST_POSTGRES_URL not set")
    reset_postgres(url)
    try:
        _roundtrip(url)
    finally:
        migrate.downgrade(url, "base")


def _concurrent_first_reports(ctx, n: int = 8) -> None:
    """n devices send their first report of the day at the same moment (BT-06.02.08 soak found an IntegrityError → 503)."""
    import threading

    from bt_license_server.services import telemetry

    barrier, failures = threading.Barrier(n), []

    def send() -> None:
        body = _batch()
        try:
            barrier.wait()
            with ctx.db.session() as s:
                telemetry.record(ctx, s, install_id=body["install_id"], product=body["product"],
                                 app_version=body["app_version"], os=body["os"],
                                 events=[{**e, "count": e.get("count", 1)} for e in body["events"]])
        except Exception as e:  # noqa: BLE001 - collected and asserted below
            failures.append(repr(e))

    threads = [threading.Thread(target=send) for _ in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert failures == []
    with ctx.db.session() as s:
        rows = {(r.event, r.value): r.count for r in s.execute(select(TelemetryDaily)).scalars()}
        assert len(s.execute(select(TelemetryInstall)).scalars().all()) == n
    assert rows == {("app_started", ""): n, ("export", "onnx"): 2 * n}


def test_concurrent_first_reports_are_all_counted(ctx):
    _concurrent_first_reports(ctx)


@pytest.mark.postgres
def test_concurrent_first_reports_are_all_counted_on_postgres(tmp_path):
    from ..conftest import make_ctx, postgres_url

    url = postgres_url()
    if not url:
        pytest.skip("BT_LICENSE_TEST_POSTGRES_URL not set")
    ctx = make_ctx(tmp_path, url)
    try:
        _concurrent_first_reports(ctx)
    finally:
        ctx.db.engine.dispose()
