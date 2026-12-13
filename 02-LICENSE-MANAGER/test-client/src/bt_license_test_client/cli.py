"""BT-03.01.48 Test Client: simulates Vision Forge / Vision Runtime against a License Server.

FOR TESTING ONLY. Not part of any product build. It uses the same SDK the products will use, so what
works here works in BT-04 / BT-05. Pinned keys come from --pin / BT_LICENSE_PINNED_KEYS; the
--trust-server-keys shortcut (trust on first use) exists only for local development.

Examples:
  bt-license-test-client --server http://127.0.0.1:8080 --trust-server-keys keys
  bt-license-test-client --store var/tc-forge.json trial --email a@example.com
  bt-license-test-client --store var/tc-forge.json status
  bt-license-test-client --store var/tc-forge.json workflow --ai-nodes 3
  bt-license-test-client --store var/tc-forge.json deactivate
  bt-license-test-client --product vision-runtime --store var/tc-rt.json runtime
"""
from __future__ import annotations

import argparse
import getpass
import json
import os
import sys
from pathlib import Path
from typing import Any

import httpx

from bt_license_client import LicenseClient, LicenseError, NetworkError, SecureStore, WorkflowLimitError

EXIT_OK, EXIT_LICENSE, EXIT_NETWORK, EXIT_USAGE = 0, 2, 3, 64


def _pins(args: argparse.Namespace) -> dict[str, str]:
    raw = args.pin or os.environ.get("BT_LICENSE_PINNED_KEYS", "")
    pins = {}
    for item in filter(None, (p.strip() for p in raw.split(","))):
        key_id, _, pub = item.partition("=")
        if not key_id or len(pub) != 43:
            raise SystemExit(f"bad --pin entry {item!r}: expected key_id=<43-char base64url public key>")
        pins[key_id] = pub
    if not pins and args.trust_server_keys:
        pins = _trust_on_first_use(args)
    if not pins:
        raise SystemExit("no pinned key: pass --pin key_id=public_key (from `bt-license-admin keys list`)")
    return pins


def _trust_on_first_use(args: argparse.Namespace) -> dict[str, str]:
    """Local development only: pin the server's root key the first time, then reuse it offline.

    Like SSH host keys: later runs never re-fetch, so a different server cannot swap the key.
    """
    pin_file = Path(args.store).with_suffix(".pins.json")
    if pin_file.exists():
        return json.loads(pin_file.read_text(encoding="utf-8"))
    server = args.server.rstrip("/")
    if not server.startswith(("http://127.0.0.1", "http://localhost")):
        raise SystemExit("--trust-server-keys is only allowed against a local server")
    keys = httpx.get(f"{server}/v1/keys", timeout=10).json()["keys"]
    pins = {k["key_id"]: k["public_key"] for k in keys if not k.get("endorsed_by")}
    pin_file.parent.mkdir(parents=True, exist_ok=True)
    pin_file.write_text(json.dumps(pins), encoding="utf-8")
    return pins


def _client(args: argparse.Namespace) -> LicenseClient:
    return LicenseClient(base_url=args.server, product=args.product, app_version=args.app_version,
                         store=SecureStore(Path(args.store)), pinned_keys=_pins(args), os_name="BT Test Client")


def _password(args: argparse.Namespace) -> str:
    return os.environ.get("BT_TEST_CLIENT_PASSWORD") or getpass.getpass("Password: ")


def _print_status(client: LicenseClient) -> dict[str, Any]:
    st = client.status()
    out = {"state": st.state.value, "usable": st.state.usable, "read_only": st.read_only, "product": st.product,
           "edition": st.edition, "refresh_after": st.refresh_after and st.refresh_after.isoformat(),
           "expires_at": st.expires_at and st.expires_at.isoformat(),
           "license_expires_at": st.license_expires_at and st.license_expires_at.isoformat(),
           "reason": st.reason, "entitlements": st.entitlements}
    print(json.dumps(out, indent=2, ensure_ascii=False))
    return out


def cmd_keys(args: argparse.Namespace) -> int:
    pins = _pins(args)
    print(",".join(f"{k}={v}" for k, v in pins.items()))
    return EXIT_OK


def cmd_trial(args: argparse.Namespace) -> int:
    client = _client(args)
    client.sign_in(args.email, _password(args))
    lics = [x for x in client.licenses() if x["term"] == "trial"]
    lic = lics[0] if lics else client.start_trial()
    client.activate(lic["license_id"], label=args.label)
    _print_status(client)
    return EXIT_OK


def cmd_activate(args: argparse.Namespace) -> int:
    client = _client(args)
    client.sign_in(args.email, _password(args))
    if args.license_id:
        license_id = args.license_id
    else:
        candidates = [x for x in client.licenses() if x["product"] == args.product and x["status"] in ("active", "not_started")]
        if not candidates:
            print("no usable licence for this product", file=sys.stderr)
            return EXIT_LICENSE
        license_id = candidates[0]["license_id"]
    client.activate(license_id, label=args.label)
    _print_status(client)
    return EXIT_OK


def cmd_status(args: argparse.Namespace) -> int:
    out = _print_status(_client(args))
    return EXIT_OK if out["usable"] else EXIT_LICENSE


def cmd_refresh(args: argparse.Namespace) -> int:
    client = _client(args)
    client.refresh()
    _print_status(client)
    return EXIT_OK


def cmd_ensure(args: argparse.Namespace) -> int:
    client = _client(args)
    client.ensure_fresh()
    out = _print_status(client)
    return EXIT_OK if out["usable"] else EXIT_LICENSE


def cmd_deactivate(args: argparse.Namespace) -> int:
    _client(args).deactivate()
    print(json.dumps({"deactivated": True}))
    return EXIT_OK


def cmd_workflow(args: argparse.Namespace) -> int:
    """Simulate saving / running a Forge workflow: Input -> N AI nodes -> Output."""
    client = _client(args)
    nodes = [{"kind": "input"}, *({"kind": "ai"} for _ in range(args.ai_nodes)), {"kind": "output"}]
    try:
        client.check_workflow(nodes)
    except WorkflowLimitError as exc:
        print(json.dumps({"allowed": False, "used": exc.used, "limit": exc.allowed}))
        return EXIT_LICENSE
    print(json.dumps({"allowed": True, "used": args.ai_nodes}))
    return EXIT_OK


def cmd_runtime(args: argparse.Namespace) -> int:
    """Simulate Vision Runtime start-up: Pro features with a valid Runtime Pro lease, otherwise Free."""
    if args.product != "vision-runtime":
        raise SystemExit("use --product vision-runtime")
    client = _client(args)
    print(json.dumps({"edition": "runtime-pro" if client.status().state.usable else "runtime-free",
                      "entitlements": client.runtime_entitlements()}, indent=2))
    return EXIT_OK


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="bt-license-test-client", description="BIOTENSOR licence test client (testing only)")
    p.add_argument("--server", default=os.environ.get("BT_LICENSE_SERVER", "http://127.0.0.1:8080"))
    p.add_argument("--product", default="vision-forge", choices=("vision-forge", "vision-runtime"))
    p.add_argument("--app-version", default="0.0.0-test")
    p.add_argument("--store", default="var/test-client-store.json", help="local licence store file")
    p.add_argument("--pin", help="pinned lease keys: key_id=public_key[,...]")
    p.add_argument("--trust-server-keys", action="store_true", help="local development only: trust the server's root key")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("keys", help="print the pinned keys").set_defaults(fn=cmd_keys)
    t = sub.add_parser("trial", help="sign in, start the Lite trial if needed, activate this computer")
    t.add_argument("--email", required=True)
    t.add_argument("--label", default="Test Client PC (sample)")
    t.set_defaults(fn=cmd_trial)
    a = sub.add_parser("activate", help="sign in and activate a licence on this computer")
    a.add_argument("--email", required=True)
    a.add_argument("--license-id")
    a.add_argument("--label", default="Test Client PC (sample)")
    a.set_defaults(fn=cmd_activate)
    sub.add_parser("status", help="offline status from the stored lease").set_defaults(fn=cmd_status)
    sub.add_parser("refresh", help="monthly validation now").set_defaults(fn=cmd_refresh)
    sub.add_parser("ensure", help="refresh if due, keep working offline").set_defaults(fn=cmd_ensure)
    sub.add_parser("deactivate", help="free this computer's seat (transfer)").set_defaults(fn=cmd_deactivate)
    w = sub.add_parser("workflow", help="check a workflow with N AI nodes against the licence")
    w.add_argument("--ai-nodes", type=int, required=True)
    w.set_defaults(fn=cmd_workflow)
    sub.add_parser("runtime", help="Vision Runtime entitlements (Free or Pro)").set_defaults(fn=cmd_runtime)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return args.fn(args)
    except LicenseError as exc:
        print(json.dumps({"error": exc.code, "message": exc.message}), file=sys.stderr)
        return EXIT_LICENSE
    except NetworkError as exc:
        print(json.dumps({"error": "network", "message": str(exc)}), file=sys.stderr)
        return EXIT_NETWORK


if __name__ == "__main__":
    sys.exit(main())
