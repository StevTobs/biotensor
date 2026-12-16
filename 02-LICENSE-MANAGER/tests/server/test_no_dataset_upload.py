"""BT-06.01.15: the cloud side has no way to receive a customer's dataset or images. SAMPLE data only."""
from __future__ import annotations

import importlib.util
import inspect as pyinspect
from pathlib import Path

import pytest
import yaml
from fastapi.routing import APIRoute
from starlette.datastructures import UploadFile

WORKSPACE = Path(__file__).resolve().parents[3]
CONTRACT = WORKSPACE / "07-SHARED" / "api-contracts" / "license-api.openapi.yaml"
TOOL = WORKSPACE / "07-SHARED" / "tools" / "check_no_cloud_upload.py"
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 2048  # not a real photo: a JPEG header and zeros


def _routes(api):
    return [r for r in api.c.app.routes if isinstance(r, APIRoute)]


def test_no_route_accepts_files_or_forms(api):
    from fastapi import params

    for route in _routes(api):
        for p in route.dependant.body_params:
            assert not isinstance(p.field_info, (params.File, params.Form)), f"{route.path} takes {p.name} as file/form"
        sig = pyinspect.signature(route.endpoint)
        for name, prm in sig.parameters.items():
            assert prm.annotation is not UploadFile and "UploadFile" not in str(prm.annotation), \
                f"{route.path} parameter {name} is an upload"


def test_contract_has_no_upload_media_types():
    api = yaml.safe_load(CONTRACT.read_text(encoding="utf-8"))
    for path, item in api["paths"].items():
        for method, op in item.items():
            if not isinstance(op, dict):
                continue
            for media in (op.get("requestBody") or {}).get("content", {}):
                assert media == "application/json", f"{method.upper()} {path} accepts {media}"


@pytest.mark.parametrize("path", ["/v1/telemetry", "/v1/support/tickets", "/v1/accounts", "/v1/activations", "/v1/trials"])
def test_image_posts_are_refused_and_not_stored(api, path):
    before = _row_counts(api)
    r = api.c.post(path, files={"file": ("cat.jpg", JPEG, "image/jpeg")})
    assert 400 <= r.status_code < 500 and r.status_code not in (404, 405), (path, r.status_code)
    r = api.c.post(path, content=JPEG, headers={"content-type": "image/jpeg"})
    assert 400 <= r.status_code < 500 and r.status_code not in (404, 405), (path, r.status_code)
    assert _row_counts(api) == before


def test_large_and_chunked_bodies_are_refused(api):
    r = api.c.post("/v1/telemetry", content=b"{" + b" " * 70_000 + b"}", headers={"content-type": "application/json"})
    assert r.status_code == 400 and "too large" in r.json()["detail"]

    def chunks():
        yield JPEG

    r = api.c.post("/v1/telemetry", content=chunks(), headers={"content-type": "application/json"})
    assert r.status_code == 400 and "Content-Length" in r.json()["detail"]


def _row_counts(api) -> dict[str, int]:
    from sqlalchemy import func, select

    from bt_license_server import models

    tables = [models.TelemetryDaily, models.SupportTicket, models.User, models.Activation, models.AuditLog]
    with api.ctx.db.session() as s:
        return {t.__tablename__: s.execute(select(func.count()).select_from(t)).scalar_one() for t in tables}


def _tool():
    spec = importlib.util.spec_from_file_location("check_no_cloud_upload", TOOL)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_workspace_egress_check_passes():
    assert _tool().scan() == []


def test_egress_check_catches_new_upload_code(tmp_path, monkeypatch):
    mod = _tool()
    (tmp_path / "03-VISION-FORGE" / "engine").mkdir(parents=True)
    (tmp_path / "03-VISION-FORGE" / "engine" / "sync.py").write_text("import boto3\nimport requests\n", encoding="utf-8")
    (tmp_path / "03-VISION-FORGE" / "ui.ts").write_text("// fetch('x') in a comment is fine\n"
                                                        "await fetch('https://example.com', {method: 'POST'})\n",
                                                        encoding="utf-8")
    (tmp_path / "03-VISION-FORGE" / "package.json").write_text('{"dependencies": {"@aws-sdk/client-s3": "3"}}',
                                                               encoding="utf-8")
    monkeypatch.setattr(mod, "ROOT", tmp_path)
    monkeypatch.setattr(mod, "ALLOWLIST", {})
    problems = "\n".join(mod.scan())
    assert "sync.py: uses cloud storage / upload SDK 'boto3'" in problems
    assert "sync.py:2: network call" in problems
    assert "ui.ts:2: network call" in problems
    assert "package.json: declares cloud storage" in problems
