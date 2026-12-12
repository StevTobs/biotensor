"""Print the export validation summary for the three SYNTHETIC test models (evidence for NATIVE_MODEL_TEST_REPORT.md).

usage: python tests/run_reference_export.py   (writes only to a temporary folder, removed afterwards)
"""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from fixtures.architectures import CASES, CLASSES, INPUT, make_registry, save_checkpoint, train_synthetic  # noqa: E402

from biotensor_engine.export import ExportRequest, export_native  # noqa: E402


def main() -> None:
    registry = make_registry()
    summary = []
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        for task, (arch, config) in CASES.items():
            ckpt = save_checkpoint(train_synthetic(task), root / f"{task}.pt")
            req = ExportRequest(ckpt, root, f"{task}-model", "pytorch", task, arch, config, INPUT, CLASSES)
            report = export_native(req, registry).report
            diffs = {c["name"]: c["max_abs_diff"] for c in report["checks"] if "max_abs_diff" in c}
            summary.append(
                {
                    "task": task,
                    "status": report["status"],
                    "checks": len(report["checks"]),
                    "failed": [c["name"] for c in report["checks"] if not c["passed"]],
                    "weights_bytes": report["artifact"]["bytes"],
                    "tensors": report["artifact"]["tensors"],
                    "max_abs_diff_overall": max(diffs.values(), default=0.0),
                    "detections_per_image": [
                        c["reference"] for c in report["checks"] if c["name"].endswith("detection_count_match")
                    ],
                    "min_mask_iou": [c["min_iou"] for c in report["checks"] if c["name"].endswith("mask_iou")],
                    "classes": next((c["classes"] for c in report["checks"] if c["name"] == "predicted_class_match"), None),
                    "environment": report["environment"],
                }
            )
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
