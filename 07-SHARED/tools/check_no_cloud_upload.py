"""BT-06.01.15: no customer dataset or image leaves the machine automatically.

Scans the product source in this workspace for code that can send data over the network and fails when such code
appears in a file that is not on the reviewed ALLOWLIST below, or when a cloud storage SDK is used or declared
anywhere. Each allowlisted file says what it sends and why that is not customer data. A new network call therefore
needs a reviewed entry here (and the privacy reasoning in its PR) before CI passes.

Standard library only:  python 07-SHARED/tools/check_no_cloud_upload.py
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

# Folders with product code. 05-TGTS holds interface documents only (TGTS is a separate project).
SCAN = ["01-WEBSITE/src", "02-LICENSE-MANAGER", "03-VISION-FORGE", "04-VISION-RUNTIME", "06-BUSINESS-CONSOLE",
        "07-SHARED", "08-INFRASTRUCTURE"]
SKIP_PARTS = {"node_modules", ".venv", "venv", "dist", "build", "out", "__pycache__", ".astro", "tests", "test",
              "__tests__", "coverage", ".pytest_cache", "site-packages", "dist-electron", "release"}
CODE_SUFFIXES = {".py", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".vue"}

# path (relative, forward slashes) -> what leaves the machine. Reviewed in BT-06.01.15.
ALLOWLIST: dict[str, str] = {
    "01-WEBSITE/src/scripts/license-api.ts":
        "Website in the browser -> License Server: account, licence and download-link calls. No dataset exists here.",
    "02-LICENSE-MANAGER/admin-dashboard/app.js":
        "Staff dashboard in the browser -> its own License Server (same origin). Admin JSON only.",
    "02-LICENSE-MANAGER/client-sdk/src/bt_license_client/client.py":
        "Forge / Runtime -> License Server: activation, lease refresh, deactivation. Sends device fingerprint, "
        "licence key and an AI node count; never images, file names or class names.",
    "02-LICENSE-MANAGER/client-sdk/src/bt_license_client/telemetry.py":
        "Opt-in only, off by default: fixed events and values (telemetry-batch.schema.json). No free text field.",
    "02-LICENSE-MANAGER/server/src/bt_license_server/context.py":
        "License Server -> its SMTP relay: account e-mails (verification, reset, ticket notice with a link only).",
    "02-LICENSE-MANAGER/deployment/gateway-localtest/mail_link.py":
        "Local test helper: reads the test mailbox on a fixed loopback URL. Not shipped.",
    "02-LICENSE-MANAGER/deployment/scripts/loadtest.py":
        "Operator load-test tool: sends synthetic requests to a License Server URL the operator gives. Not shipped.",
    "02-LICENSE-MANAGER/test-client/src/bt_license_test_client/cli.py":
        "Developer test client for the License Server (activation / lease calls). Not shipped.",
    "03-VISION-FORGE/desktop/electron/main/updater.ts":
        "Download only (BT-06.03.10): GETs the signed forge-update.json and the installer over HTTPS; sends only the "
        "app version in the User-Agent. No project data, images or licence.",
    "03-VISION-FORGE/engine/biotensor_engine/export/backends/tflite_backend.py":
        "Imports requests only to replace onnx2tf's sample-image download with a function that raises: blocks egress.",
    "03-VISION-FORGE/engine/biotensor_engine/export/examples/rest_client.py":
        "Customer example: sends the customer's own pictures to their Vision Runtime REST API (127.0.0.1 default).",
    "03-VISION-FORGE/host/src/bt_forge_host/ai_setup.py":
        "Download only: fetches pinned AI runtime / weight files over HTTPS with a fixed User-Agent. Uploads nothing.",
    "03-VISION-FORGE/desktop/scripts/make_ai_offline_pack.py":
        "Build tool, download only: public PyTorch / PyPI wheels and pinned weights (SHA-256 checked). Not shipped.",
    "03-VISION-FORGE/engine/devtools/fetch_weights.py":
        "Developer tool, download only: pinned weight URLs with SHA-256 check. Not shipped.",
    "03-VISION-FORGE/desktop/electron/main/main.ts":
        "net.fetch of a local file:// URL only (reading a picked file). The report window blocks every non-data: "
        "request. No remote host.",
}

# Anything that can open a connection. Python imports / JS calls.
NETWORK_PY = re.compile(
    r"^\s*(?:import|from)\s+(urllib\.request|urllib3|http\.client|httpx|requests|aiohttp|smtplib|ftplib|paramiko|"
    r"socket|websockets?|grpc)\b", re.M)
NETWORK_JS = re.compile(
    r"\b(?:net\.fetch|fetch|axios(?:\.\w+)?|sendBeacon|https?\.request|https?\.get)\s*\(|\bnew\s+(?:XMLHttpRequest|"
    r"WebSocket|EventSource)\b|from\s+['\"](?:node:)?(?:https?|net|tls|dgram)['\"]|require\(['\"](?:node:)?"
    r"(?:https?|net|tls|dgram)['\"]\)")
# Cloud storage / upload SDKs: never in product code or its dependencies.
CLOUD = re.compile(
    r"\b(boto3|botocore|aiobotocore|s3fs|google[.-]cloud|gcsfs|azure[.-]storage|azure-blob|@azure/storage|"
    r"@aws-sdk|aws-sdk|dropbox|minio|firebase|supabase|cloudinary|roboflow|wandb|clearml|comet_ml|mlflow)\b", re.I)
MANIFESTS = {"pyproject.toml", "package.json", "requirements.txt"}


def _skipped(path: Path) -> bool:
    rel = path.relative_to(ROOT).parts
    return any(p in SKIP_PARTS for p in rel) or path.name.startswith("test_") or ".test." in path.name \
        or ".spec." in path.name


def _strip_comments(text: str, suffix: str) -> str:
    if suffix == ".py":
        return re.sub(r"(?m)#.*$", "", text)
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"(?m)(^|[^:])//.*$", r"\1", text)


def scan() -> list[str]:
    problems: list[str] = []
    found: set[str] = set()
    for top in SCAN:
        base = ROOT / top
        if not base.exists():
            continue
        for path in sorted(base.rglob("*")):
            if not path.is_file() or _skipped(path) or path == Path(__file__).resolve():
                continue
            rel = path.relative_to(ROOT).as_posix()
            if path.name in MANIFESTS:
                for m in CLOUD.finditer(path.read_text(encoding="utf-8", errors="replace")):
                    problems.append(f"{rel}: declares cloud storage / upload package {m.group(0)!r}")
                continue
            if path.suffix not in CODE_SUFFIXES:
                continue
            code = _strip_comments(path.read_text(encoding="utf-8", errors="replace"), path.suffix)
            if m := CLOUD.search(code):
                problems.append(f"{rel}: uses cloud storage / upload SDK {m.group(0)!r}")
            pattern = NETWORK_PY if path.suffix == ".py" else NETWORK_JS
            if m := pattern.search(code):
                found.add(rel)
                if rel not in ALLOWLIST:
                    line = code[: m.start()].count("\n") + 1
                    problems.append(f"{rel}:{line}: network call {m.group(0).strip()!r} is not on the reviewed "
                                    "allowlist (07-SHARED/tools/check_no_cloud_upload.py)")
    for rel in sorted(set(ALLOWLIST) - found):
        problems.append(f"{rel}: allowlisted but has no network code any more - remove the entry")
    return problems


def main() -> int:
    problems = scan()
    for p in problems:
        print(f"FAIL {p}")
    print(f"{'OK' if not problems else 'FAILED'}: {len(ALLOWLIST)} reviewed network file(s), {len(problems)} problem(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
