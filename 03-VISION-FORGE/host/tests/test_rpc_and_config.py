"""JSON-RPC framing, config validation and the real host process over stdio."""
from __future__ import annotations

import io
import json
import subprocess
import sys
from pathlib import Path

import pytest

from bt_forge_host.config import ConfigError, load_config, parse_config
from bt_forge_host.rpc import (
    INVALID_PARAMS,
    INVALID_REQUEST,
    METHOD_NOT_FOUND,
    PARSE_ERROR,
    RpcError,
    Server,
)

KEY = "zqWrckJyeNtFaYPmijPEqx1z7_DYkowvAcOfHjpK3RI"  # a syntactically valid sample public key (test only)


def cfg(**lic):
    return {"environment": "test", "license": {"base_url": "https://www.biotensor.tech/api/license", **lic}}


# ------------------------------------------------------------------ config


def test_production_style_config_without_keys_is_valid_but_not_configured():
    c = parse_config(cfg())
    assert c.license_base_url == "https://www.biotensor.tech/api/license" and not c.licensing_configured


def test_pinned_key_makes_licensing_configured():
    assert parse_config(cfg(pinned_keys={"lease-20261212-abc": KEY})).licensing_configured


@pytest.mark.parametrize("url", ["http://127.0.0.1:18090", "http://localhost:8080/api/license/"])
def test_http_allowed_only_for_loopback(url):
    assert parse_config(cfg(base_url=url)).license_base_url == url.rstrip("/")


@pytest.mark.parametrize("url", [
    "http://www.biotensor.tech/api/license", "http://192.168.1.10:8080", "ftp://x", "https://u:p@host",
    "https://host/?q=1", "https://host/#f", "", None, 5, "https://" + "a" * 600,
])
def test_bad_base_urls_are_refused(url):
    with pytest.raises(ConfigError):
        parse_config(cfg(base_url=url))


@pytest.mark.parametrize("keys", [
    {"k": "short"}, {"k": KEY + "AAAA"}, {"bad id!": KEY}, {"k": 5}, ["k"], {"k": "not base64 !!"},
])
def test_bad_pinned_keys_are_refused(keys):
    with pytest.raises(ConfigError):
        parse_config(cfg(pinned_keys=keys))


@pytest.mark.parametrize("doc", [[], {"license": {}}, {"environment": "Prod!", "license": {}}, {"environment": "x"}])
def test_bad_config_shape_is_refused(doc):
    with pytest.raises(ConfigError):
        parse_config(doc)


def test_config_file_errors(tmp_path: Path):
    with pytest.raises(ConfigError):
        load_config(tmp_path / "missing.json")
    p = tmp_path / "c.json"
    p.write_bytes(b"\xff\xfe")
    with pytest.raises(ConfigError):
        load_config(p)
    p.write_text("x" * (65 * 1024))
    with pytest.raises(ConfigError):
        load_config(p)


# ------------------------------------------------------------------ framing


def server(**handlers):
    return Server(handlers, io.StringIO())


def call(srv, msg):
    return srv.handle_line(msg if isinstance(msg, str) else json.dumps(msg))


def test_request_and_result():
    srv = server(echo=lambda p: p)
    assert call(srv, {"jsonrpc": "2.0", "id": 7, "method": "echo", "params": {"a": 1}}) == {
        "jsonrpc": "2.0", "id": 7, "result": {"a": 1}}


@pytest.mark.parametrize(("line", "code"), [
    ("{not json", PARSE_ERROR),
    ('{"jsonrpc":"1.0","id":1,"method":"echo"}', INVALID_REQUEST),
    ('{"jsonrpc":"2.0","id":1}', INVALID_REQUEST),
    ('[1,2]', INVALID_REQUEST),
    ('{"jsonrpc":"2.0","id":true,"method":"echo"}', INVALID_REQUEST),
    ('{"jsonrpc":"2.0","id":{"x":1},"method":"echo"}', INVALID_REQUEST),
    ('{"jsonrpc":"2.0","id":1,"method":"echo","params":[1]}', INVALID_PARAMS),
    ('{"jsonrpc":"2.0","id":1,"method":"nope"}', METHOD_NOT_FOUND),
])
def test_protocol_errors(line, code):
    assert call(server(echo=lambda p: p), line)["error"]["code"] == code


def test_oversized_message_is_refused():
    big = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "echo", "params": {"x": "a" * (1024 * 1024)}})
    assert call(server(echo=lambda p: p), big)["error"]["code"] == INVALID_REQUEST


def test_notification_gets_no_response():
    assert call(server(echo=lambda p: p), {"jsonrpc": "2.0", "method": "echo"}) is None


def test_handler_bug_is_masked_and_engine_keeps_running(capsys):
    def boom(_p):
        raise KeyError("secret-internal-detail")

    srv = server(boom=boom, echo=lambda p: p)
    r = call(srv, {"jsonrpc": "2.0", "id": 1, "method": "boom"})
    assert r["error"]["data"]["code"] == "BT-ENG-9000" and "secret" not in json.dumps(r)
    assert "secret-internal-detail" not in capsys.readouterr().err
    assert call(srv, {"jsonrpc": "2.0", "id": 2, "method": "echo"})["result"] == {}


def test_parameters_are_never_logged(capsys):
    def fail(_p):
        raise RpcError(-32000, "nope", {"code": "BT-LIC-1402"})

    srv = server(**{"license.signIn": fail})
    call(srv, {"jsonrpc": "2.0", "id": 1, "method": "license.signIn",
               "params": {"email": "a@example.com", "password": "hunter2-Sample!"}})
    err = capsys.readouterr().err
    assert "hunter2" not in err and "a@example.com" not in err and "BT-LIC-1402" in err


# ------------------------------------------------------------------ the real process over stdio


def run_host(tmp_path: Path, config: dict, lines: list[str]) -> tuple[list[dict], str, int]:
    cfg_path = tmp_path / "forge.config.json"
    cfg_path.write_text(json.dumps(config), encoding="utf-8")
    proc = subprocess.run(  # noqa: S603 - fixed interpreter and module
        [sys.executable, "-m", "bt_forge_host", "--config", str(cfg_path), "--data-dir", str(tmp_path / "data"),
         "--app-version", "0.1.0"],
        input="\n".join(lines) + "\n", capture_output=True, text=True, encoding="utf-8", timeout=60, check=False)
    out = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    return out, proc.stderr, proc.returncode


def test_process_speaks_only_json_rpc_on_stdout(tmp_path: Path):
    lines = [
        json.dumps({"jsonrpc": "2.0", "id": 1, "method": "engine.hello"}),
        "garbage",
        json.dumps({"jsonrpc": "2.0", "id": 2, "method": "license.status"}),
        json.dumps({"jsonrpc": "2.0", "id": 3, "method": "license.signIn",
                    "params": {"email": "a@example.com", "password": "Sample-Password-1"}}),
    ]
    out, err, code = run_host(tmp_path, cfg(), lines)
    assert code == 0
    assert [m.get("id") for m in out] == [1, None, 2, 3]
    assert out[0]["result"]["protocol"] == 1 and out[0]["result"]["licensing_configured"] is False
    assert out[1]["error"]["code"] == PARSE_ERROR
    assert out[2]["result"]["configured"] is False
    assert out[3]["error"]["data"]["code"] == "BT-ENG-1002"
    assert "Sample-Password-1" not in err
    assert all(json.loads(line)["event"] for line in err.splitlines() if line.startswith("{"))


def test_process_with_unreachable_server_keeps_running(tmp_path: Path):
    config = cfg(base_url="http://127.0.0.1:9", pinned_keys={"lease-test": KEY})  # port 9: nothing listens
    lines = [json.dumps({"jsonrpc": "2.0", "id": 1, "method": "license.signIn",
                         "params": {"email": "a@example.com", "password": "Sample-Password-1"}}),
             json.dumps({"jsonrpc": "2.0", "id": 2, "method": "license.refresh"})]
    out, _err, code = run_host(tmp_path, config, lines)
    assert code == 0
    assert out[0]["error"]["data"]["code"] == "BT-ENG-1001"
    assert out[1]["result"]["state"] == "not_activated"


def test_process_refuses_bad_config(tmp_path: Path):
    out, err, code = run_host(tmp_path, {"environment": "test", "license": {"base_url": "http://example.com"}}, [])
    assert code == 2 and out == [] and "startup_failed" in err


# ------------------------------------------------------------------ committed environment configs


CONFIG_DIR = Path(__file__).resolve().parents[2] / "desktop" / "config"


def test_committed_production_config_is_valid_and_pinned():
    c = load_config(CONFIG_DIR / "forge.config.production.json")
    assert c.environment == "production"
    assert c.license_base_url == "https://www.biotensor.tech/api/license"
    assert c.licensing_configured  # public key from the production server (BT-03, 2026-12-13)
    assert "lease-20261213-003366" in c.pinned_keys


def test_committed_configs_hold_no_private_material():
    for path in CONFIG_DIR.glob("*.json"):
        text = path.read_text(encoding="utf-8").lower()
        for word in ("private", "secret", "password", "token", "-----begin"):
            assert word not in text, f"{path.name} contains {word}"


def test_engine_registers_project_creation_with_licence_methods(tmp_path):
    from bt_forge_host.__main__ import build_handlers

    handlers = build_handlers(parse_config({"environment": "test", "license": {"base_url": "http://127.0.0.1:1",
                                                                           "pinned_keys": {}}}),
                              tmp_path, "0.1.0")
    assert "project.create" in handlers and "license.status" in handlers
    # Without a licence configuration a project cannot be created (BT-ENG-2007), nothing is written.
    with pytest.raises(RpcError) as e:
        handlers["project.create"]({"name": "P", "task": "detection", "location": str(tmp_path)})
    assert e.value.data["code"] == "BT-ENG-2007"
    assert not (tmp_path / "P").exists()
