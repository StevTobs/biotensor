"""Entry point: `python -m bt_forge_host --config <file> --data-dir <dir> --app-version <v>`
(optional: `--ai-python <exe> --ai-dir <dir>` for training in development; the installed app passes
`--ai-home <dir> --uv <exe> --engine-wheels <dir> --weights-manifest <file>` so the AI engine can be installed
on demand, BT-06.03.03).

Started by the desktop app's main process. Speaks JSON-RPC on stdin/stdout; logs to stderr.
"""
from __future__ import annotations

import argparse
import io
import os
import platform
import sys
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

from bt_license_client import LicenseClient, SecureStore

from . import __version__
from .ai_setup import AiSetupService, follow_base_python, venv_python
from .autolabel import AutoLabelService
from .backup import BackupService
from .config import ConfigError, HostConfig, load_config
from .dataset import DatasetService
from .dataset_tools import DatasetTools
from .hardware import HardwareService
from .jobs import Jobs
from .license_service import PRODUCT, LicenseService
from .project_service import ProjectService
from .recent_projects import RecentProjects
from .rpc import PROTOCOL_VERSION, Server, log
from .segment_assist import SegmentAssistService
from .shapes import ShapeService
from .training import TrainingService
from .workflow import WorkflowService

APP_VERSION_MAX = 40


def build_handlers(config: HostConfig, data_dir: Path, app_version: str,
                   on_shutdown: list[Callable[[], None]] | None = None,
                   ai_python: Path | None = None, ai_dir: Path | None = None,
                   ai_home: Path | None = None, uv: Path | None = None, engine_wheels: Path | None = None,
                   weights_manifest: Path | None = None) -> dict[str, Any]:
    factory = None
    if config.licensing_configured:
        store = SecureStore(data_dir / "license" / "license.dat")

        def factory() -> LicenseClient:
            return LicenseClient(base_url=config.license_base_url, product=PRODUCT, app_version=app_version,
                                 store=store, pinned_keys=config.pinned_keys, timeout=10.0)

    service = LicenseService(config, factory)
    projects = ProjectService(app_version, service.current_status, recent=RecentProjects(data_dir))
    # B-09: finished jobs are listed again after a restart · Task 3: the full list needs forge.app.background_jobs
    jobs = Jobs(history=data_dir / "jobs" / "history.json", license_status=service.current_status)
    dataset = DatasetService(projects, jobs)
    tools = DatasetTools(projects, jobs, dataset)
    shapes = ShapeService(projects, dataset)
    if ai_home and not ai_python and (ai_home / ".venv" / "bt-ready").is_file() \
            and follow_base_python(ai_home / ".venv", Path(sys.executable)):
        ai_python, ai_dir = venv_python(ai_home / ".venv"), ai_home
    training = TrainingService(projects, jobs, ai_python, ai_dir, data_dir / "weights")
    autolabel = AutoLabelService(projects, jobs, dataset, shapes, training, weights_manifest, data_dir / "weights")
    segment_assist = SegmentAssistService(projects)
    workflow = WorkflowService(projects, jobs, training, service.check_workflow)
    training.tools = tools
    ai_setup = AiSetupService(jobs, ai_home, uv, engine_wheels, weights_manifest, data_dir / "weights",
                              on_ready=training.use_engine, on_weights=training.refresh_probe)
    backups = BackupService(projects, jobs, app_version)
    hardware = HardwareService(jobs, training, data_dir)
    # Loading PyTorch takes seconds: find the device and models in the background at start-up.
    threading.Thread(target=training.options, args=({},), name="ai-probe", daemon=True).start()
    training.engine_gate = ai_setup.engine_problem  # B-17
    # B-17: an app update brings a new engine wheel: install it over the old engine (offline, seconds) at start-up
    threading.Thread(target=ai_setup.ensure_engine_current, name="ai-engine-check", daemon=True).start()
    projects.before_close.append(lambda folder: jobs.stop_project(str(folder)))  # jobs end before their project
    if on_shutdown is not None:
        on_shutdown.append(training.shutdown)
        on_shutdown.append(projects.shutdown)  # closes the open project and releases its lock

    def hello(_params: dict[str, Any]) -> dict[str, Any]:
        return {"engine": "bt-forge-host", "version": __version__, "protocol": PROTOCOL_VERSION,
                "python": platform.python_version(), "environment": config.environment,
                "licensing_configured": config.licensing_configured}

    return {"engine.hello": hello, **service.handlers(), **projects.handlers(), **jobs.handlers(),
            **dataset.handlers(),
            **tools.handlers(), **shapes.handlers(), **training.handlers(), **autolabel.handlers(),
            **segment_assist.handlers(), **workflow.handlers(),
            **backups.handlers(), **ai_setup.handlers(),
            **hardware.handlers()}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="bt-forge-host")
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--app-version", required=True)
    parser.add_argument("--ai-python", type=Path, help="Python of the AI engine (PyTorch); training is off without it")
    parser.add_argument("--ai-dir", type=Path, help="folder of the AI engine package (03-VISION-FORGE/engine)")
    parser.add_argument("--ai-home", type=Path, help="where the installed app keeps its AI engine")
    parser.add_argument("--uv", type=Path, help="bundled uv used to install the AI engine")
    parser.add_argument("--engine-wheels", type=Path, help="folder with the bundled AI engine wheel")
    parser.add_argument("--weights-manifest", type=Path, help="pinned pretrained weights (weights.json)")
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
    handlers = build_handlers(config, args.data_dir, args.app_version, on_shutdown, args.ai_python, args.ai_dir,
                              args.ai_home, args.uv, args.engine_wheels, args.weights_manifest)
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
