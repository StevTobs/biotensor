"""Loaded models and the Free / Pro rules that apply to them (one process = one ModelService)."""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any

from PIL import Image

from biotensor_runtime.errors import RuntimeErrorCode, RuntimeFailure
from biotensor_runtime.licensing import Licensing, RuntimeConfig
from biotensor_runtime.loader import LoadedModel, load_package


class ModelService:
    def __init__(self, licensing: Licensing, config: RuntimeConfig | None = None, device: str = "auto") -> None:
        self.licensing = licensing
        self.config = config or RuntimeConfig()
        self.device = device
        self.models: dict[str, LoadedModel] = {}
        self._lock = threading.RLock()

    def load(self, path: Path, *, model_id: str | None = None, prefer: str | None = None) -> LoadedModel:
        with self._lock:
            self.licensing.require_activation()
            if model_id and model_id in self.models:
                raise RuntimeFailure(RuntimeErrorCode.INVALID_REQUEST, f"Model id '{model_id}' is already in use.", 409)
            if self.models and not self.licensing.has("runtime.inference.multi_model"):
                raise RuntimeFailure(
                    RuntimeErrorCode.LIMIT_REACHED, "Vision Runtime Free runs one model at a time; unload it first or use Runtime Pro.", 403
                )
            model = load_package(
                path,
                device=self.device,
                prefer=prefer,
                trusted_keys=self.config.trusted_package_keys,
                require_trusted=self.config.require_trusted_packages,
                model_id=model_id,
            )
            missing = [f for f in model.manifest["runtime"].get("requires", []) if not self.licensing.has(f)]
            if missing:
                model.close()
                self.licensing.require(missing[0])
            self.models[model.model_id] = model
            return model

    def get(self, model_id: str) -> LoadedModel:
        model = self.models.get(model_id)
        if model is None:
            raise RuntimeFailure(RuntimeErrorCode.MODEL_NOT_LOADED, f"Model '{model_id}' is not loaded.", 404)
        return model

    def unload(self, model_id: str) -> None:
        with self._lock:
            self.get(model_id)
            self.models.pop(model_id).close()

    def infer(self, model_id: str, im: Image.Image, **kw: Any) -> dict[str, Any]:
        return self.get(model_id).infer(im, **kw)

    def close(self) -> None:
        with self._lock:
            for m in list(self.models.values()):
                m.close()
            self.models.clear()
