"""Run in a fresh Python process: load an exported artifact and save its raw outputs.

usage: reload_worker.py <artifact_dir> <inputs.safetensors> <outputs.safetensors>
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import torch  # noqa: E402
from fixtures.architectures import make_registry  # noqa: E402
from safetensors.torch import load_file, save_file  # noqa: E402

from biotensor_engine.export import load_native  # noqa: E402


def main() -> None:
    artifact, inputs, outputs = (Path(a) for a in sys.argv[1:4])
    native = load_native(artifact, make_registry(), device="cpu")
    x = load_file(str(inputs))["x"]
    with torch.inference_mode():
        out = native.model(x)
    save_file({k: v.contiguous() for k, v in out.items()}, str(outputs))


if __name__ == "__main__":
    main()
