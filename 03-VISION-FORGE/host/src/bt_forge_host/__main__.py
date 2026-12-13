"""Entry point: `python -m bt_forge_host --config <file> --data-dir <dir> --app-version <v>`.

Started by the desktop app's main process. Speaks JSON-RPC on stdin/stdout; logs to stderr.
"""
from __future__ import annotations

import argparse
import io
import os
import platform
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from bt_license_client import LicenseClient, SecureStore

from . import __version__
from .config import ConfigError, HostConfig, load_config
from .license_service import PRODUCT, LicenseService
from .project_service import ProjectService
from .recent_projects import RecentProjects
from .rpc import PROTOCOL_VERSION, Server, log

APP_VERSION_MAX = 40


def build_handlers(config: HostConfig, data_dir: Path, app_version: str,
                   on_shutdown: list[Callable[[], None]] | None = None) -> dict[str, Any]:
    factory = None
    if config.licensing_configured:
        store = SecureStore(data_dir / "license" / "license.dat")

        def factory() -> LicenseClient:
            return LicenseClient(base_url=config.license_base_url, product=PRODUCT, app_version=app_version,
                                 store=store, pinned_keys=config.pinned_keys, timeout=10.0)

    service = LicenseService(config, factory)
    projects = ProjectService(app_version, service.current_status, recent=RecentProjects(data_dir))
    if on_shutdown is not None:
        on_shutdown.append(projects.shutdown)  # closes the open project and releases its lock

    def hello(_params: dict[str, Any]) -> dict[str, Any]:
        return {"engine": "bt-forge-host", "version": __version__, "protocol": PROTOCOL_VERSION,
                "python": platform.python_version(), "environment": config.environment,
                "licensing_configured": config.licensing_configured}

    return {"engine.hello": hello, **service.handlers(), **projects.handlers()}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="bt-forge-host")
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--app-version", required=True)
    args = parser.parse_args(argv)

    if not args.app_version or len(args.app_version) > APP_VERSION_MAX:
        log("startup_failed", reason="invalid app version")
        return 2
    try:
        config = load_config(args.config)
    except ConfigError as exc:
        log("startup_failed", reason=str(exc))
        return 2

    # The protocol owns the real stdout. Anything printed by a library goes to stderr instead.
    # Native code writing to fd 1 is redirected as well, so it cannot corrupt the protocol stream.
    sys.stdout.flush()
    protocol_fd = os.dup(1)
    os.dup2(2, 1)
    protocol_out = io.TextIOWrapper(os.fdopen(protocol_fd, "wb"), encoding="utf-8", newline="\n",
                                    write_through=True)
    sys.stdout = sys.stderr
    protocol_in = io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8", errors="replace", newline="\n")

    on_shutdown: list[Callable[[], None]] = []
    handlers = build_handlers(config, args.data_dir, args.app_version, on_shutdown)
    log("started", version=__version__, environment=config.environment,
        licensing_configured=config.licensing_configured, pid=os.getpid())
    try:
        Server(handlers, protocol_out).serve(protocol_in)
    finally:
        for fn in on_shutdown:
            fn()
    log("stopped")
    return 0


if __name__ == "__main__":
    sys.exit(main())
