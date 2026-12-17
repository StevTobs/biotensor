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
    """The Git catalog names the real files; without them on disk the release stays hidden (checked in production)."""
    set_setting(ctx, download_files_dir=tmp_path / "none")
    assert api.c.get("/v1/releases").json()["releases"] == []
    set_setting(ctx, download_files_dir=None)
    releases = {r["product"]: r for r in api.c.get("/v1/releases").json()["releases"]}
    assert set(releases) == {"vision-forge", "vision-runtime"}
    runtime = releases["vision-runtime"]
    assert runtime["version"] == "0.1.0"
    assert runtime["platforms"] == ["windows-x64"]
    (exe,) = runtime["files"]
    assert exe["name"] == "BIOTENSOR-Vision-Runtime-Setup-0.1.0.exe"
    assert exe["size"] == 227790584
    assert exe["sha256"] == "dc1a2f4ed0d50c5ca3c774fe4aec8dcf5f318bc26ce3e73801c766718f7609d3"
    rel = releases["vision-forge"]
    assert rel["version"] == "0.1.5"
    assert rel["platforms"] == ["macos-arm64", "windows-x64"]
    files = {f["platform"]: f for f in rel["files"]}
    assert files["windows-x64"]["size"] == 208155718
    assert files["windows-x64"]["sha256"] == "b9bcbcadbfc32365245378cde44b2fdcffe3e35feeadd1f8642c6120f2082a7d"
    assert files["macos-arm64"]["name"] == "BIOTENSOR-Vision-Forge-0.1.5-mac-arm64-preview.dmg"
    assert files["macos-arm64"]["size"] == 235338266
    assert files["macos-arm64"]["sha256"] == "204242cf75015fdeac21af439e7b79a79d6f3955c91e23709b0a6e05bc1b406f"


# ---------------------------------------------------------------- Mac dmg next to the Windows installer

DMG = "Sample-0.1.0-mac-arm64.dmg"


@pytest.fixture
def two_platform_release(ctx, tmp_path):
    """SAMPLE release (test data only) with a Windows exe and a Mac dmg."""
    release = {"product": "vision-forge", "version": "0.1.0", "released_at": "2026-12-01", "files": [
        {"platform": "windows-x64", "name": "Sample-Setup-0.1.0.exe", "size": 4, "sha256": "0" * 64},
        {"platform": "macos-arm64", "name": DMG, "size": 6, "sha256": "1" * 64}]}
    path = tmp_path / "releases.two.json"
    path.write_text(json.dumps({"version": 1, "releases": [release]}), encoding="utf-8")
    set_setting(ctx, releases_file=path)
    return release


def test_each_platform_gets_its_own_installer(api, ctx, two_platform_release):
    rel = api.c.get("/v1/releases").json()["releases"][0]
    assert rel["platforms"] == ["macos-arm64", "windows-x64"]
    _, auth = api.user()
    r = api.c.post("/v1/downloads", headers=auth, json={**BODY, "platform": "macos-arm64"})
    assert r.status_code == 201, r.text
    got = api.c.get(r.json()["url"].split("127.0.0.1:8080")[1])
    assert got.headers["x-accel-redirect"] == f"/_protected_downloads/vision-forge/0.1.0/{DMG}"
    assert got.headers["content-disposition"] == f'attachment; filename="{DMG}"'
    # no platform (sites and apps from before Mac was offered) = the Windows installer, as before
    assert api.c.get(link(api, auth)).headers["x-accel-redirect"] == INTERNAL
    w = api.c.post("/v1/downloads", headers=auth, json={**BODY, "platform": "windows-x64"}).json()["url"]
    assert api.c.get(w.split("127.0.0.1:8080")[1]).headers["x-accel-redirect"] == INTERNAL
    with ctx.db.session() as s:
        assert sorted(s.execute(select(DownloadToken.platform)).scalars()) == \
            ["macos-arm64", "windows-x64", "windows-x64"]


def test_platform_without_an_installer_or_unknown_gets_no_link(api, sample_release):
    _, auth = api.user()
    r = api.c.post("/v1/downloads", headers=auth, json={**BODY, "platform": "macos-arm64"})
    assert r.status_code == 404 and r.json()["code"] == "BT-LIC-4404"
    for bad in ("../windows-x64", "macos", "", 5):
        assert api.c.post("/v1/downloads", headers=auth, json={**BODY, "platform": bad}).status_code == 400


def test_a_missing_dmg_does_not_hide_the_windows_installer(api, ctx, two_platform_release, tmp_path):
    root = tmp_path / "releases"
    put_file(root)                      # only the exe is uploaded so far
    set_setting(ctx, download_files_dir=root)
    (rel,) = api.c.get("/v1/releases").json()["releases"]
    assert rel["platforms"] == ["windows-x64"] and [f["name"] for f in rel["files"]] == ["Sample-Setup-0.1.0.exe"]
    _, auth = api.user()
    r = api.c.post("/v1/downloads", headers=auth, json={**BODY, "platform": "macos-arm64"})
    assert r.json()["code"] == "BT-LIC-4404"
    (root / "vision-forge" / "0.1.0" / DMG).write_bytes(b"y" * 6)
    assert api.c.get("/v1/releases").json()["releases"][0]["platforms"] == ["macos-arm64", "windows-x64"]


def test_a_mac_link_is_not_served_the_windows_file_when_the_dmg_goes(api, ctx, two_platform_release, tmp_path):
    root = tmp_path / "releases"
    put_file(root)
    (root / "vision-forge" / "0.1.0" / DMG).write_bytes(b"y" * 6)
    set_setting(ctx, download_files_dir=root)
    _, auth = api.user()
    path = api.c.post("/v1/downloads", headers=auth, json={**BODY, "platform": "macos-arm64"}).json()["url"]
    (root / "vision-forge" / "0.1.0" / DMG).unlink()
    r = api.c.get(path.split("127.0.0.1:8080")[1])
    assert r.status_code == 404 and r.json()["code"] == "BT-LIC-4404" and "x-accel-redirect" not in r.headers


def test_migration_0012_adds_the_link_platform_and_goes_back(tmp_path):
    from sqlalchemy import inspect

    from bt_license_server import migrate
    from bt_license_server.db import make_engine

    url = f"sqlite:///{(tmp_path / 'm.db').as_posix()}"
    migrate.upgrade(url)
    engine = make_engine(url)
    try:
        cols = lambda: {c["name"] for c in inspect(engine).get_columns("download_tokens")}  # noqa: E731
        assert "platform" in cols()
        migrate.downgrade(url, "0011")
        assert "platform" not in cols() and "token_hash" in cols()
        migrate.upgrade(url)
        assert "platform" in cols()
    finally:
        engine.dispose()
