"""Application version management (BT-06.01.07) and signed update manifests (BT-06.01.08).

SAMPLE data only: versions and SHA-256 values are made up, no installer exists.
"""
from __future__ import annotations

import json
import uuid
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator, FormatChecker
from sqlalchemy import select

from bt_license_server.models import AuditLog
from bt_license_server.services.releases import MANIFEST_CONTEXT, version_key
from bt_license_server.signing import canonical_json, verify

REL = "/v1/admin/releases"
SHA = "ab" * 32


@pytest.fixture(autouse=True)
def _empty_catalog(ctx, tmp_path: Path) -> None:
    """Only console releases in these tests: the packaged catalog lists the real 0.1.0 installer (BT-03.01.51)."""
    path = tmp_path / "releases.empty.json"
    path.write_text(json.dumps({"version": 1, "releases": []}), encoding="utf-8")
    object.__setattr__(ctx.settings, "releases_file", path)


def _file(platform: str = "windows-x64") -> dict:
    return {"platform": platform, "file_name": f"BIOTENSOR-Sample-{platform}.exe", "sha256": SHA, "size": 123_456}


def _create(api, csrf, version: str = "1.0.0", key: str | None = None, **extra) -> dict:
    body = {"product": "vision-forge", "version": version, "files": [_file()], **extra}
    r = api.c.post(REL, headers={**csrf, "Idempotency-Key": key or str(uuid.uuid4())}, json=body)
    assert r.status_code == 201, r.text
    return r.json()


def _publish(api, csrf, rel: dict) -> dict:
    r = api.c.post(f"{REL}/{rel['release_id']}/publish", headers=csrf, json={"row_version": rel["row_version"]})
    assert r.status_code == 200, r.text
    return r.json()


def _audit(api, rid: str) -> list[str]:
    with api.ctx.db.session() as s:
        return [a.action for a in s.execute(select(AuditLog).where(AuditLog.target_id == rid).order_by(AuditLog.id)).scalars()]


def _verify(api, manifest: dict) -> bool:
    keys = {k["key_id"]: k["public_key"] for k in api.c.get("/v1/keys").json()["keys"]}
    doc = {k: v for k, v in manifest.items() if k != "signature"}
    return verify(keys[manifest["key_id"]], manifest["signature"], MANIFEST_CONTEXT + canonical_json(doc))


def test_semver_precedence():
    vs = ["1.0.1", "1.0.0", "1.0.0-rc.1", "1.0.0-beta.11", "1.0.0-beta.2", "1.0.0-alpha", "0.9.9", "1.0.0-alpha.1"]
    assert sorted(vs, key=version_key) == ["0.9.9", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-beta.2", "1.0.0-beta.11",
                                           "1.0.0-rc.1", "1.0.0", "1.0.1"]


def test_lifecycle_draft_publish_withdraw(api):
    csrf = api.admin_login("bt_admin")
    rel = _create(api, csrf, release_notes="แก้บั๊กการ export (ตัวอย่าง)\nบรรทัดที่สอง")
    assert rel["status"] == "draft" and rel["row_version"] == 1
    assert api.c.get("/v1/releases").json()["releases"] == []  # drafts are not public
    pub = _publish(api, csrf, rel)
    assert pub["status"] == "published" and pub["published_at"]
    assert _publish(api, csrf, pub) == pub  # repeated publish: same answer, no second audit
    listed = api.c.get("/v1/releases").json()["releases"]
    f = _file()
    assert listed == [{"product": "vision-forge", "version": "1.0.0", "released_at": pub["published_at"][:10],
                       "platforms": ["windows-x64"],
                       "files": [{"platform": f["platform"], "name": f["file_name"], "size": f["size"],
                                  "sha256": f["sha256"]}]}]
    r = api.c.post(f"{REL}/{rel['release_id']}/withdraw", headers=csrf, json={"row_version": pub["row_version"],
                                                                             "reason": "crash on start (sample)"})
    assert r.status_code == 200 and r.json()["status"] == "withdrawn"
    assert api.c.get("/v1/releases").json()["releases"] == []
    assert _audit(api, rel["release_id"]) == ["release.create", "release.publish", "release.withdraw"]
    # withdrawn is final
    w = r.json()
    assert api.c.patch(f"{REL}/{rel['release_id']}", headers=csrf,
                       json={"row_version": w["row_version"], "release_notes": "x"}).status_code == 409
    assert api.c.post(f"{REL}/{rel['release_id']}/publish", headers=csrf,
                      json={"row_version": w["row_version"]}).status_code == 409


def test_withdrawn_release_blocks_download_link_even_if_listed_in_file(api, sample_release):
    csrf = api.admin_login("bt_admin")
    rel = _publish(api, csrf, _create(api, csrf, version=sample_release["version"]))
    api.c.post(f"{REL}/{rel['release_id']}/withdraw", headers=csrf, json={"row_version": rel["row_version"], "reason": "r"})
    _, auth = api.user()
    r = api.c.post("/v1/downloads", headers=auth, json={"product": "vision-forge", "version": sample_release["version"]})
    assert r.status_code == 404 and r.json()["code"] == "BT-LIC-4404"


def test_published_release_can_be_downloaded(api):
    csrf = api.admin_login("bt_admin")
    _publish(api, csrf, _create(api, csrf, version="1.2.0"))
    _publish(api, csrf, _create(api, csrf, version="1.3.0-beta.1", channel="beta"))
    _, auth = api.user()
    for v in ("1.2.0", "1.3.0-beta.1"):  # a beta is not on the public list but its testers can download it
        r = api.c.post("/v1/downloads", headers=auth, json={"product": "vision-forge", "version": v})
        assert r.status_code == 201, r.text
    assert [r["version"] for r in api.c.get("/v1/releases").json()["releases"]] == ["1.2.0"]


def test_create_validation_duplicate_and_idempotency(api):
    csrf = api.admin_login("bt_admin")
    key = str(uuid.uuid4())
    a = _create(api, csrf, key=key)
    assert _create(api, csrf, key=key) == a  # same key, same body: cached answer
    r = api.c.post(REL, headers={**csrf, "Idempotency-Key": str(uuid.uuid4())},
                   json={"product": "vision-forge", "version": "1.0.0"})
    assert r.status_code == 409  # duplicate product + version
    bad = [
        {"product": "vision-forge", "version": "1.0"},
        {"product": "vision-forge", "version": "01.0.0"},
        {"product": "other", "version": "1.0.0"},
        {"product": "vision-forge", "version": "1.0.1", "channel": "nightly"},
        {"product": "vision-forge", "version": "1.0.1", "files": [_file(), _file()]},
        {"product": "vision-forge", "version": "1.0.1", "files": [{**_file(), "sha256": "XYZ"}]},
        {"product": "vision-forge", "version": "1.0.1", "files": [{**_file(), "file_name": "../evil.exe"}]},
        {"product": "vision-forge", "version": "1.0.1", "release_notes": "a\x00b"},
        {"product": "vision-forge", "version": "1.0.1", "release_notes": "x" * 5001},
        {"product": "vision-forge", "version": "1.0.1", "min_supported_version": "2.0.0"},
        {"product": "vision-forge", "version": "1.0.1", "unknown": 1},
    ]
    for body in bad:
        r = api.c.post(REL, headers={**csrf, "Idempotency-Key": str(uuid.uuid4())}, json=body)
        assert r.status_code == 400, (body, r.text)
    assert api.c.post(REL, headers=csrf, json={"product": "vision-forge", "version": "1.0.2"}).status_code == 400


def test_publish_needs_files_and_edit_rules(api):
    csrf = api.admin_login("bt_admin")
    rel = _create(api, csrf, files=[])
    r = api.c.post(f"{REL}/{rel['release_id']}/publish", headers=csrf, json={"row_version": 1})
    assert r.status_code == 409 and "SHA-256" in r.json()["detail"]
    r = api.c.patch(f"{REL}/{rel['release_id']}", headers=csrf, json={"row_version": 1, "files": [_file("linux-x64")]})
    assert r.status_code == 200 and r.json()["row_version"] == 2
    # stale row_version: someone else changed it
    assert api.c.patch(f"{REL}/{rel['release_id']}", headers=csrf,
                       json={"row_version": 1, "channel": "beta"}).status_code == 409
    pub = _publish(api, csrf, r.json())
    assert api.c.patch(f"{REL}/{rel['release_id']}", headers=csrf,
                       json={"row_version": pub["row_version"], "files": [_file()]}).status_code == 409
    r = api.c.patch(f"{REL}/{rel['release_id']}", headers=csrf,
                    json={"row_version": pub["row_version"], "min_supported_version": "0.9.0", "release_notes": "n"})
    assert r.status_code == 200 and r.json()["min_supported_version"] == "0.9.0"
    same = api.c.patch(f"{REL}/{rel['release_id']}", headers=csrf,
                       json={"row_version": r.json()["row_version"], "release_notes": "n"})
    assert same.json()["row_version"] == r.json()["row_version"]  # no change, no new version or audit
    assert _audit(api, rel["release_id"]).count("release.update") == 2
    assert api.c.patch(f"{REL}/{rel['release_id']}", headers=csrf,
                       json={"row_version": r.json()["row_version"], "files": None}).status_code == 400
    assert api.c.patch(f"{REL}/{uuid.uuid4()}", headers=csrf, json={"row_version": 1}).status_code == 404


def test_access(api):
    assert api.c.get(REL).status_code == 401
    _, auth = api.user()
    assert api.c.get(REL, headers=auth).status_code == 401
    for role in ("bt_sales", "bt_support"):
        csrf = api.admin_login(role)
        assert api.c.get(REL).status_code == 200
        r = api.c.post(REL, headers={**csrf, "Idempotency-Key": str(uuid.uuid4())},
                       json={"product": "vision-forge", "version": "9.9.9"})
        assert r.status_code == 403
    csrf = api.admin_login("bt_admin")
    assert api.c.post(REL, headers={"Idempotency-Key": str(uuid.uuid4())},
                      json={"product": "vision-forge", "version": "9.9.9"}).status_code == 403  # no CSRF token


# ---------------------------------------------------------------- update manifest (BT-06.01.08)


def test_update_manifest_is_signed_and_picks_latest(api):
    csrf = api.admin_login("bt_admin")
    for v in ("1.0.0", "1.1.0", "1.0.5"):
        _publish(api, csrf, _create(api, csrf, version=v, release_notes=f"notes {v} (sample)"))
    _create(api, csrf, version="2.0.0")  # draft: never offered
    _publish(api, csrf, _create(api, csrf, version="1.2.0-beta.1", channel="beta"))
    _publish(api, csrf, _create(api, csrf, version="1.3.0", files=[_file("linux-x64")]))  # other platform only

    m = api.c.get("/v1/updates/vision-forge", params={"current": "1.0.0"}).json()
    assert m["update_available"] is True and m["mandatory"] is False and m["latest"]["version"] == "1.1.0"
    assert m["latest"]["files"] == [_file()] and m["latest"]["release_notes"] == "notes 1.1.0 (sample)"
    assert m["type"] == "bt.update-manifest" and m["issued_at"] < m["expires_at"]
    assert _verify(api, m)
    tampered = {**m, "latest": {**m["latest"], "version": "9.9.9"}}
    assert not _verify(api, tampered)
    # the lease signature format cannot be replayed as a manifest (domain separation)
    doc = {k: v for k, v in m.items() if k != "signature"}
    keys = {k["key_id"]: k["public_key"] for k in api.c.get("/v1/keys").json()["keys"]}
    assert not verify(keys[m["key_id"]], m["signature"], canonical_json(doc))

    assert api.c.get("/v1/updates/vision-forge", params={"current": "1.1.0"}).json()["update_available"] is False
    assert api.c.get("/v1/updates/vision-forge", params={"current": "1.1.0"}).json()["latest"] is None
    beta = api.c.get("/v1/updates/vision-forge", params={"current": "1.1.0", "channel": "beta"}).json()
    assert beta["latest"]["version"] == "1.2.0-beta.1"
    linux = api.c.get("/v1/updates/vision-forge", params={"current": "1.0.0", "platform": "linux-x64"}).json()
    assert linux["latest"]["version"] == "1.3.0"
    assert api.c.get("/v1/updates/vision-runtime", params={"current": "0.1.0"}).json()["update_available"] is False


def test_mandatory_update_and_withdrawal(api):
    csrf = api.admin_login("bt_admin")
    _publish(api, csrf, _create(api, csrf, version="1.0.0"))
    new = _publish(api, csrf, _create(api, csrf, version="1.1.0", min_supported_version="1.0.5"))
    m = api.c.get("/v1/updates/vision-forge", params={"current": "1.0.0"}).json()
    assert m["mandatory"] is True and m["latest"]["min_supported_version"] == "1.0.5"
    api.c.post(f"{REL}/{new['release_id']}/withdraw", headers=csrf, json={"row_version": new["row_version"], "reason": "r"})
    m = api.c.get("/v1/updates/vision-forge", params={"current": "1.0.0"}).json()
    assert m["update_available"] is False and m["mandatory"] is False  # a withdrawn version is never offered


@pytest.mark.parametrize("params", [{"current": "1.0"}, {"current": ""}, {"current": "1.0.0", "channel": "nightly"},
                                    {"current": "1.0.0", "platform": "macos"}, {"current": "1" * 41}])
def test_update_check_validation(api, params):
    assert api.c.get("/v1/updates/vision-forge", params=params).status_code == 400


def test_update_check_unknown_product_and_no_personal_data(api):
    assert api.c.get("/v1/updates/other", params={"current": "1.0.0"}).status_code == 404
    m = api.c.get("/v1/updates/vision-forge", params={"current": "1.0.0"}).json()
    assert set(m) == {"schema_version", "type", "product", "channel", "platform", "current_version", "update_available",
                      "mandatory", "latest", "issued_at", "expires_at", "key_id", "signature"}


def test_update_check_without_signing_key_is_503(api):
    from bt_license_server.models import SigningKey
    with api.ctx.db.session() as s:
        for k in s.execute(select(SigningKey)).scalars():
            k.status = "revoked"
    r = api.c.get("/v1/updates/vision-forge", params={"current": "1.0.0"})
    assert r.status_code == 503 and r.json()["code"] == "BT-LIC-5510"


def test_real_manifests_match_the_shared_schema(api):
    schema = json.loads((Path(__file__).resolve().parents[3] / "07-SHARED" / "api-contracts"
                         / "license-update-manifest.schema.json").read_text(encoding="utf-8"))
    validator = Draft202012Validator(schema, format_checker=FormatChecker())
    csrf = api.admin_login("bt_admin")
    _publish(api, csrf, _create(api, csrf, version="1.1.0", min_supported_version="1.0.0", release_notes="n (sample)"))
    _publish(api, csrf, _create(api, csrf, version="1.2.0"))  # no release notes, no minimum
    for current in ("1.0.0", "1.1.0", "1.2.0", "2.0.0-beta.1"):
        m = api.c.get("/v1/updates/vision-forge", params={"current": current}).json()
        assert not [e.message for e in validator.iter_errors(m)], (current, m)


def _roundtrip(url: str) -> None:
    from sqlalchemy import inspect, text

    from bt_license_server import migrate
    from bt_license_server.db import make_engine

    migrate.upgrade(url)
    engine = make_engine(url)
    try:
        rid = uuid.uuid4().hex if url.startswith("sqlite") else str(uuid.uuid4())
        with engine.begin() as conn:
            conn.execute(text("INSERT INTO releases (id, product, version, files, created_at) "
                              "VALUES (:id, 'vision-forge', '1.0.0', '[]', CURRENT_TIMESTAMP)"), {"id": rid})
            row = conn.execute(text("SELECT channel, status, row_version FROM releases")).one()
            assert tuple(row) == ("stable", "draft", 1)
        migrate.downgrade(url, "0008")
        assert "releases" not in inspect(engine).get_table_names()
        assert "organizations" in inspect(engine).get_table_names()
        migrate.upgrade(url)
        assert "releases" in inspect(engine).get_table_names()
    finally:
        engine.dispose()


def test_migration_0009_upgrade_downgrade_upgrade_sqlite(tmp_path):
    _roundtrip(f"sqlite:///{(tmp_path / 'm.db').as_posix()}")


@pytest.mark.postgres
def test_migration_0009_upgrade_downgrade_upgrade_postgres():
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
