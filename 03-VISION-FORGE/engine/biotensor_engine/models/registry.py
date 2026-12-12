"""Architecture registry: the only way a model class is chosen.

An exported artifact names an architecture; the class is looked up here and never
loaded from the artifact itself, so a model file cannot bring its own code.
The production registry (licensed models from AI_LICENSE_REVIEW) is BT-04 work;
until then callers pass a registry that they fill themselves (tests use tiny
synthetic architectures).
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from torch import nn

from biotensor_engine.errors import EngineError, ExportErrorCode

# Same names as `task` in 07-SHARED/api-contracts/model-package.schema.json.
TASKS = ("classification", "detection", "instance-segmentation")

# Output tensors each task's model must return from forward(): a dict of these keys.
TASK_OUTPUTS: dict[str, tuple[str, ...]] = {
    "classification": ("logits",),
    "detection": ("pred_logits", "pred_boxes"),
    "instance-segmentation": ("pred_logits", "pred_boxes", "pred_masks"),
}


@dataclass(frozen=True)
class ArchitectureSpec:
    name: str
    task: str
    build: Callable[[Mapping[str, Any]], nn.Module]

    def __post_init__(self) -> None:
        if self.task not in TASKS:
            raise ValueError(f"unknown task {self.task!r}")


class ArchitectureRegistry:
    def __init__(self, specs: list[ArchitectureSpec] | None = None) -> None:
        self._specs: dict[str, ArchitectureSpec] = {}
        for spec in specs or []:
            self.register(spec)

    def register(self, spec: ArchitectureSpec) -> None:
        if spec.name in self._specs:
            raise ValueError(f"architecture {spec.name!r} already registered")
        self._specs[spec.name] = spec

    def get(self, name: str) -> ArchitectureSpec:
        spec = self._specs.get(name)
        if spec is None:
            raise EngineError(
                ExportErrorCode.UNSUPPORTED_ARCHITECTURE,
                f"Architecture '{name[:64]}' is not in the model registry of this engine.",
            )
        return spec
