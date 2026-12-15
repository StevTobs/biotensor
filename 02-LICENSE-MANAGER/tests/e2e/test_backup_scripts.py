"""deployment/scripts backup.sh, verify-backup.sh, restore.sh against a real PostgreSQL in Docker (BT-06.01.12, 13).

Uses a throwaway container and a throwaway gpg key (SAMPLE data only). Skipped without Docker, sh or gpg.
"""
from __future__ import annotations

import os
import shutil
import socket
import subprocess
import tempfile
import time
import uuid
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

pytestmark = [pytest.mark.e2e, pytest.mark.postgres]
SCRIPTS = Path(__file__).resolve().parents[2] / "deployment" / "scripts"


def _msys(p: Path) -> str:
    """C:\\x\\y -> /c/x/y for tools from Git for Windows (gpg); unchanged elsewhere."""
    s = p.as_posix()
    return f"/{s[0].lower()}{s[2:]}" if os.name == "nt" and s[1:2] == ":" else s


def _docker_ok() -> bool:
    if not (shutil.which("docker") and shutil.which("sh") and shutil.which("gpg")):
        return False
    return subprocess.run(["docker", "info"], capture_output=True, check=False).returncode == 0


pytestmark.append(pytest.mark.skipif(not _docker_ok(), reason="needs Docker, sh and gpg"))


def _port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture
def stack(tmp_path):
    """A 'compose' shim so the scripts drive plain containers: postgres and license-server map to one container."""
    name = f"bt-backup-test-{uuid.uuid4().hex[:8]}"
    gnupg: Path | None = None
    port = _port()
    subprocess.run(["docker", "run", "-d", "--name", name, "--label", "purpose=bt06-test", "-e", "POSTGRES_USER=bt_license",
                    "-e", "POSTGRES_DB=bt_license", "-e", "POSTGRES_PASSWORD=sample-only", "-p", f"127.0.0.1:{port}:5432",
                    "postgres:16-alpine"], check=True, capture_output=True)
    try:
        for _ in range(60):
            if subprocess.run(["docker", "exec", name, "pg_isready", "-U", "bt_license", "-d", "bt_license"],
                              capture_output=True, check=False).returncode == 0:
                break
            time.sleep(1)
        time.sleep(2)
        url = f"postgresql+psycopg://bt_license:sample-only@127.0.0.1:{port}/bt_license"
        from ..conftest import make_ctx
        ctx = make_ctx(tmp_path, url)  # schema + an active signing key
        with ctx.db.session() as s:
            s.execute(text("INSERT INTO organizations (id, name, created_at) VALUES (:i, 'Sample Backup Org', now())"),
                       {"i": uuid.uuid4()})
        ctx.db.engine.dispose()
        subprocess.run(["docker", "exec", name, "sh", "-c", "mkdir -p /keys && echo sample-key > /keys/lease-sample.pem"],
                       check=True)
        shim = tmp_path / "compose-shim.sh"
        shim.write_text(f"""#!/bin/sh
cmd="$1"; shift
case "$cmd" in
  exec) [ "$1" = "-T" ] && shift; shift; exec docker exec -i {name} "$@" ;;
  stop|start) exit 0 ;;
esac
exit 1
""", encoding="utf-8", newline="\n")
        gnupg = Path(tempfile.mkdtemp(prefix="btg"))  # short path: the gpg-agent socket name has a length limit
        env = {**os.environ, "BT_LICENSE_COMPOSE": f"sh {_msys(shim)}", "GNUPGHOME": _msys(gnupg), "MSYS_NO_PATHCONV": "1"}
        subprocess.run(["gpg", "--batch", "--passphrase", "", "--quick-gen-key",
                        "BT Backup Sample <backup-sample@example.invalid>", "ed25519", "cert", "1d"],
                       env=env, check=True, capture_output=True)
        listing = subprocess.run(["gpg", "--list-keys", "--with-colons"], env=env, check=True, capture_output=True,
                                 text=True).stdout.splitlines()
        fpr = next(ln.split(":")[9] for ln in listing if ln.startswith("fpr"))
        subprocess.run(["gpg", "--batch", "--passphrase", "", "--quick-add-key", fpr, "cv25519", "encr", "1d"], env=env,
                       check=True, capture_output=True)
        yield {"name": name, "url": url, "env": env, "out": tmp_path / "backups"}
    finally:
        if gnupg is not None:
            subprocess.run(["gpgconf", "--kill", "gpg-agent"], env={**os.environ, "GNUPGHOME": _msys(gnupg)},
                           capture_output=True, check=False)
            shutil.rmtree(gnupg, ignore_errors=True)
        subprocess.run(["docker", "rm", "-f", name], capture_output=True, check=False)


def _sh(script: str, *args: str, env: dict) -> subprocess.CompletedProcess:
    return subprocess.run(["sh", str(SCRIPTS / script), *args], env=env, capture_output=True, text=True, timeout=300,
                          check=False)


def test_encrypted_backup_verify_prune_and_restore(stack):
    out, env = stack["out"], {**stack["env"], "BT_BACKUP_GPG_RECIPIENT": "backup-sample@example.invalid"}
    out.mkdir()
    old = out / "bt-license-20200101T000000Z.dump.gpg"
    old.write_bytes(b"old sample")
    os.utime(old, (time.time() - 40 * 86400,) * 2)

    r = _sh("backup.sh", "--with-keys", "--keep-days", "30", _msys(out), env=env)
    assert r.returncode == 0, r.stderr
    names = sorted(p.name for p in out.iterdir())
    dumps = [n for n in names if n.startswith("bt-license-2") and n.endswith(".dump.gpg")]
    keys = [n for n in names if n.startswith("bt-license-keys-") and n.endswith(".tar.gpg")]
    assert len(dumps) == 1 and len(keys) == 1 and old.name not in names and "pruned" in r.stdout
    assert f"{dumps[0]}.sha256" in names and f"{keys[0]}.sha256" in names and "LAST_BACKUP" in names
    assert not [n for n in names if n.endswith((".dump", ".tar"))]  # no plain copy left behind
    assert b"sample-key" not in (out / keys[0]).read_bytes()  # the private key archive is really encrypted

    r = _sh("verify-backup.sh", _msys(out / dumps[0]), env=env)
    assert r.returncode == 0, r.stderr
    assert "OK " in r.stdout and "organizations=1" in r.stdout and "schema=" in r.stdout

    # a damaged file is refused before anything is restored
    bad = out / "bt-license-damaged.dump.gpg"
    bad.write_bytes((out / dumps[0]).read_bytes()[:-10] + b"0123456789")
    shutil.copy(out / f"{dumps[0]}.sha256", out / f"{bad.name}.sha256")
    (out / f"{bad.name}.sha256").write_text((out / f"{dumps[0]}.sha256").read_text().replace(dumps[0], bad.name))
    r = _sh("verify-backup.sh", _msys(bad), env=env)
    assert r.returncode == 3 and "checksum" in r.stderr
    r = _sh("restore.sh", _msys(bad), "--yes", env=env)
    assert r.returncode == 3

    # disaster: the data is gone; restore the encrypted dump into the "live" database
    engine = create_engine(stack["url"])
    with engine.begin() as c:
        c.execute(text("DELETE FROM organizations"))
    engine.dispose()
    r = _sh("restore.sh", _msys(out / dumps[0]), env=env)
    assert r.returncode == 2  # refuses without --yes
    r = _sh("restore.sh", _msys(out / dumps[0]), "--yes", env=env)
    assert r.returncode == 0, r.stderr
    engine = create_engine(stack["url"])
    with engine.connect() as c:
        assert c.execute(text("SELECT name FROM organizations")).scalar_one() == "Sample Backup Org"
        assert c.execute(text("SELECT count(*) FROM signing_keys WHERE status = 'active'")).scalar_one() == 1
    engine.dispose()


def test_plain_backup_still_works(stack):
    out = stack["out"]
    r = _sh("backup.sh", _msys(out), env=stack["env"])
    assert r.returncode == 0, r.stderr
    dumps = [p for p in out.iterdir() if p.name.endswith(".dump")]
    assert len(dumps) == 1 and (out / f"{dumps[0].name}.sha256").exists()
    r = _sh("verify-backup.sh", _msys(dumps[0]), env=stack["env"])
    assert r.returncode == 0, r.stderr


def test_verify_refuses_garbage(stack, tmp_path):
    junk = tmp_path / "junk.dump"
    junk.write_bytes(b"not a pg_dump file (sample)")
    r = _sh("verify-backup.sh", _msys(junk), env=stack["env"])
    assert r.returncode == 5, r.stdout + r.stderr
