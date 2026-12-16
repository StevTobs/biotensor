"""BT-03.01.51: installers are sent only after a one-time link is checked (X-Accel-Redirect, no public file URL).

Release entries and files here are SAMPLE test data; no real installer is used.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from sqlalchemy import func, select

from bt_license_server.models import AuditLog, Download, DownloadToken

BODY = {"product": "vision-forge", "version": "0.1.0"}
INTERNAL = "/_protected_downloads/vision-forge/0.1.0/Sample-Setup-0.1.0.exe"


def set_setting(ctx, **kw):
    for k, v in kw.items():
        object.__setattr__(ctx.settings, k, v)


def link(api, auth) -> str:
    r = api.c.post("/v1/downloads", headers=auth, json=BODY)
    assert r.status_code == 201, r.text
    return r.json()["url"].split("127.0.0.1:8080")[1]


def put_file(root: Path, size: int = 4) -> None:
    d = root / "vision-forge" / "0.1.0"
    d.mkdir(parents=True, exist_ok=True)
    (d / "Sample-Setup-0.1.0.exe").write_bytes(b"x" * size)


def test_valid_link_hands_the_file_to_the_gateway(api, ctx, sample_release):
    _, auth = api.user()
    r = api.c.get(link(api, auth), follow_redirects=False)
    assert r.status_code == 200 and r.content == b""   # the gateway sends the bytes, never this server
    assert r.headers["x-accel-redirect"] == INTERNAL
    assert r.headers["content-disposition"] == 'attachment; filename="Sample-Setup-0.1.0.exe"'
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["content-type"] == "application/octet-stream"
    assert "location" not in r.headers                 # no public URL to copy and share
    with ctx.db.session() as s:
        assert s.execute(select(func.count()).select_from(Download)).scalar_one() == 1
        assert s.execute(select(func.count()).select_from(AuditLog)
                         .where(AuditLog.action == "download.redeem")).scalar_one() == 1


@pytest.mark.parametrize("token", ["", "short", "A" * 40, "A" * 200, "..%2F..%2Fetc%2Fpasswd" + "A" * 30])
def test_missing_wrong_or_crafted_token_gets_no_file(api, sample_release, token):
    r = api.c.get(f"/v1/downloads/{token}", follow_redirects=False)
    assert r.status_code in (307, 400, 404, 405)   # "" = /v1/downloads/ → slash redirect to the POST-only route
    assert "x-accel-redirect" not in r.headers


def test_link_is_one_time_even_when_clicked_twice(api, sample_release):
    _, auth = api.user()
    path = link(api, auth)
    assert "x-accel-redirect" in api.c.get(path).headers
    again = api.c.get(path)
    assert again.status_code == 400 and again.json()["code"] == "BT-LIC-0401"
    assert "x-accel-redirect" not in again.headers


def test_link_expires_after_ten_minutes(api, sample_release):
    _, auth = api.user()
    path = link(api, auth)
    api.travel(11 / 1440)
    r = api.c.get(path)
    assert r.status_code == 400 and "x-accel-redirect" not in r.headers


def test_unverified_and_signed_out_users_get_no_link(api, sample_release):
    from tests.conftest import PASSWORD
    assert api.c.post("/v1/downloads", json=BODY).status_code == 401
    email = api.register(verify=False)
    assert api.c.post("/v1/auth/token", json={"email": email, "password": PASSWORD}).status_code == 403


def test_release_hidden_until_the_file_is_on_the_server(api, ctx, sample_release, tmp_path):
    root = tmp_path / "releases"
    set_setting(ctx, download_files_dir=root)
    _, auth = api.user()
    assert api.c.get("/v1/releases").json()["releases"] == []
    assert api.c.post("/v1/downloads", headers=auth, json=BODY).json()["code"] == "BT-LIC-4404"
    put_file(root, size=3)                                   # partial upload: size does not match
    assert api.c.get("/v1/releases").json()["releases"] == []
    put_file(root, size=4)
    assert [r["version"] for r in api.c.get("/v1/releases").json()["releases"]] == ["0.1.0"]
    assert api.c.get(link(api, auth)).headers["x-accel-redirect"] == INTERNAL


def test_file_removed_after_link_was_made_keeps_the_link_unspent(api, ctx, sample_release, tmp_path):
    root = tmp_path / "releases"
    put_file(root)
    set_setting(ctx, download_files_dir=root)
    _, auth = api.user()
    path = link(api, auth)
    (root / "vision-forge" / "0.1.0" / "Sample-Setup-0.1.0.exe").unlink()
    r = api.c.get(path)
    assert r.status_code == 404 and r.json()["code"] == "BT-LIC-4404" and "x-accel-redirect" not in r.headers
    with ctx.db.session() as s:
        assert s.execute(select(DownloadToken.used_at)).scalar_one() is None   # rolled back, not spent
        assert s.execute(select(func.count()).select_from(Download)).scalar_one() == 0
    put_file(root)
    assert api.c.get(path).headers["x-accel-redirect"] == INTERNAL


def test_downloads_not_configured_is_503_not_a_broken_link(api, ctx, sample_release):
    set_setting(ctx, download_internal_path="")
    _, auth = api.user()
    r = api.c.post("/v1/downloads", headers=auth, json=BODY)
    assert r.status_code == 503 and "url" not in r.text


@pytest.mark.parametrize("name", ["../secret.exe", "..", ".hidden", "a/b.exe", "a\\b.exe", "a..b/../x", "",
                                  "x" * 200, "setup.exe\x00.txt"])
def test_release_with_a_path_in_the_file_name_is_ignored(api, ctx, tmp_path, name):
    path = tmp_path / "releases.json"
    path.write_text(json.dumps({"releases": [{"product": "vision-forge", "version": "0.1.0", "files": [
        {"platform": "windows-x64", "name": name, "size": 1, "sha256": "a" * 64}]}]}), encoding="utf-8")
    set_setting(ctx, releases_file=path)
    assert api.c.get("/v1/releases").json()["releases"] == []
    _, auth = api.user()
    assert api.c.post("/v1/downloads", headers=auth, json=BODY).json()["code"] == "BT-LIC-4404"


@pytest.mark.parametrize("version", ["../../etc", "0.1.0/../../x", "0.1.0%2F..", "1.0"])
def test_path_tricks_in_product_or_version(api, sample_release, version):
    _, auth = api.user()
    r = api.c.post("/v1/downloads", headers=auth, json={"product": "vision-forge", "version": version})
    assert r.status_code in (400, 404)
    r = api.c.post("/v1/downloads", headers=auth, json={"product": "../vision-forge", "version": "0.1.0"})
    assert r.status_code == 400


def test_releases_list_shows_size_and_checksum(api, sample_release):
    rel = api.c.get("/v1/releases").json()["releases"][0]
    assert rel["platforms"] == ["windows-x64"]
    assert rel["files"] == [{"platform": "windows-x64", "name": "Sample-Setup-0.1.0.exe", "size": 4,
                             "sha256": "0" * 64}]


def test_packaged_catalog_lists_the_real_installers(api, ctx, tmp_path):
    """The Git catalog names the real files; without them on disk the releases stay hidden (checked in production)."""
    set_setting(ctx, download_files_dir=tmp_path / "none")
    assert api.c.get("/v1/releases").json()["releases"] == []
    set_setting(ctx, download_files_dir=None)
    rels = {r["product"]: r for r in api.c.get("/v1/releases").json()["releases"]}
    assert set(rels) == {"vision-forge", "vision-runtime"}
    forge, runtime = rels["vision-forge"], rels["vision-runtime"]
    assert forge["version"] == "0.1.1"
    assert forge["files"][0]["size"] == 207981255
    assert forge["files"][0]["sha256"] == "1411a9f440bcc7172db59f10ffc3b6c9817b52f69cec873b274f4db96411d7d7"
    assert runtime["version"] == "0.1.0" and runtime["platforms"] == ["windows-x64"]
    assert runtime["files"] == [{"platform": "windows-x64", "name": "BIOTENSOR-Vision-Runtime-Setup-0.1.0.exe",
                                 "size": 227753809,
                                 "sha256": "31c4cc4c723c5b4a66d50fd454fcb84eeb3a67ad4ba05444264308fd181a5ff6"}]


def test_runtime_download_needs_a_verified_account_like_forge(api, ctx, tmp_path):
    """Vision Runtime uses the same rule as Vision Forge: signed in with a verified e-mail; a link works once."""
    d = tmp_path / "vision-runtime" / "0.1.0"
    d.mkdir(parents=True)
    with open(d / "BIOTENSOR-Vision-Runtime-Setup-0.1.0.exe", "wb") as f:
        f.truncate(227753809)  # SAMPLE file of the catalog size (sparse where supported); the content is not read
    set_setting(ctx, download_files_dir=tmp_path)
    body = {"product": "vision-runtime", "version": "0.1.0"}
    assert api.c.post("/v1/downloads", json=body).status_code == 401
    _, auth = api.user()
    r = api.c.post("/v1/downloads", headers=auth, json=body)
    assert r.status_code == 201, r.text
    url = r.json()["url"].split("127.0.0.1:8080")[1]
    got = api.c.get(url, follow_redirects=False)
    assert got.status_code == 200
    assert got.headers["x-accel-redirect"] == \
        "/_protected_downloads/vision-runtime/0.1.0/BIOTENSOR-Vision-Runtime-Setup-0.1.0.exe"
    assert api.c.get(url, follow_redirects=False).status_code == 400  # one-time link
