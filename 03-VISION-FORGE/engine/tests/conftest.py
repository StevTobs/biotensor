from __future__ import annotations

import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

sys.path.insert(0, str(Path(__file__).parent))

from fixtures.architectures import CASES, CLASSES, INPUT, make_registry, save_checkpoint, train_synthetic  # noqa: E402

from biotensor_engine.export import ExportRequest  # noqa: E402
from biotensor_engine.models import ArchitectureRegistry  # noqa: E402

TASKS = list(CASES)


@pytest.fixture(scope="session")
def registry() -> ArchitectureRegistry:
    return make_registry()


@pytest.fixture(scope="session")
def checkpoints(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Path]:
    root = tmp_path_factory.mktemp("checkpoints")
    return {task: save_checkpoint(train_synthetic(task), root / f"{task}.pt") for task in TASKS}


@pytest.fixture
def make_request(tmp_path: Path, checkpoints: dict[str, Path]) -> Callable[..., ExportRequest]:
    out = tmp_path / "exports"
    out.mkdir()

    def _make(task: str = "classification", **overrides: Any) -> ExportRequest:
        arch, config = CASES[task]
        fields: dict[str, Any] = {
            "checkpoint": checkpoints[task],
            "output_dir": out,
            "name": f"{task}-model",
            "framework": "pytorch",
            "task": task,
            "architecture": arch,
            "architecture_config": dict(config),
            "input": INPUT,
            "classes": CLASSES,
            "device": "cpu",
        }
        fields.update(overrides)
        return ExportRequest(**fields)

    return _make
