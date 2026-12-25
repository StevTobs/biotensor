"""Validate the API contracts in 07-SHARED/api-contracts (BT-01.03.07). Used by CI.

Checks:
  1. Every *.schema.json is a valid JSON Schema 2020-12.
  2. Every examples/<name>.example.json validates against <name>.schema.json.
  3. Known-bad variants of the examples are rejected (the schemas are not too loose).
  4. The OpenAPI file parses, every local $ref resolves, every component schema is valid
     JSON Schema, and every {path_param} is declared.
  5. error-codes.json: codes are unique, well-formed and use an error HTTP status.

Run from the workspace root:  python 07-SHARED/api-contracts/tools/validate_contracts.py
Requires: pyyaml, jsonschema (>= 4.18).
"""
import copy
import json
import re
import sys
from pathlib import Path

import yaml
from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parents[1]
errors = []


def check(ok, message):
    print(("PASS " if ok else "FAIL ") + message)
    if not ok:
        errors.append(message)


def load_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


schemas = {p.name.removesuffix(".schema.json"): load_json(p) for p in sorted(ROOT.glob("*.schema.json"))}
for name, schema in schemas.items():
    try:
        Draft202012Validator.check_schema(schema)
        check(True, f"schema {name} is valid JSON Schema 2020-12")
    except Exception as exc:  # noqa: BLE001 - report any schema error
        check(False, f"schema {name}: {exc}")


def validator(name):
    return Draft202012Validator(schemas[name], format_checker=FormatChecker())


examples = {p.name.removesuffix(".example.json"): load_json(p) for p in sorted((ROOT / "examples").glob("*.example.json"))}
name_map = {"lease": "license-lease", "model-package": "model-package", "update-manifest": "update-manifest",
            "license-update-manifest": "license-update-manifest", "telemetry-batch": "telemetry-batch"}
for name, doc in examples.items():
    errs = list(validator(name_map[name]).iter_errors(doc))
    check(not errs, f"example {name} validates" + ("" if not errs else f": {errs[0].message}"))

# Known-bad variants must be rejected.
bad_cases = {
    "license-lease": [
        ("unknown edition", lambda d: d.update(edition="ultimate")),
        ("missing signature", lambda d: d.pop("signature")),
        ("short fingerprint", lambda d: d["device"].update(fingerprint="abc")),
        ("bad entitlement key", lambda d: d["entitlements"].update({"Forge Export": True})),
        ("extra field", lambda d: d.update(debug=True)),
        ("catalog_version 0", lambda d: d.update(catalog_version=0)),
    ],
    "model-package": [
        ("unknown major format", lambda d: d.update(format_version="2.0")),
        ("model path outside models/", lambda d: d["models"][0].update(path="../evil.onnx")),
        ("bad sha256", lambda d: d["models"][0].update(sha256="xyz")),
        ("no classes", lambda d: d.update(classes=[])),
        ("unknown task", lambda d: d.update(task="pose")),
        ("unknown edition", lambda d: d["created_by"].update(edition="ultimate")),
    ],
    "update-manifest": [
        ("http installer", lambda d: d["latest"]["installer"].update(url="http://example.com/x.exe")),
        ("bad sha256", lambda d: d["latest"]["installer"].update(sha256="ABC")),
        ("not a plain version", lambda d: d["latest"].update(version="1.0.0-beta")),
        ("missing signature", lambda d: d.pop("signature")),
        ("unknown product", lambda d: d.update(product="tgts")),
        ("extra field", lambda d: d.update(debug=True)),
    ],
    "license-update-manifest": [
        ("missing signature", lambda d: d.pop("signature")),
        ("bad version", lambda d: d["latest"].update(version="1.1")),
        ("bad sha256", lambda d: d["latest"]["files"][0].update(sha256="XYZ")),
        ("file name with path", lambda d: d["latest"]["files"][0].update(file_name="../evil.exe")),
        ("unknown platform", lambda d: d.update(platform="macos")),
        ("extra field", lambda d: d.update(debug=True)),
    ],
    "telemetry-batch": [
        ("unknown event", lambda d: d["events"].append({"name": "file_opened"})),
        ("value with a path", lambda d: d["events"][1].update(value="C:/data/cat.jpg")),
        ("free text field", lambda d: d["events"][0].update(class_names=["cat"])),
        ("extra top-level field", lambda d: d.update(hostname="lab-pc")),
        ("bad install id", lambda d: d.update(install_id="user@example.com")),
        ("too many events", lambda d: d.update(events=[{"name": "app_started"}] * 51)),
    ],
}
for schema_name, cases in bad_cases.items():
    example = examples[{v: k for k, v in name_map.items()}[schema_name]]
    for label, mutate in cases:
        doc = copy.deepcopy(example)
        mutate(doc)
        check(not validator(schema_name).is_valid(doc), f"{schema_name} rejects: {label}")

# OpenAPI checks.
api_path = ROOT / "license-api.openapi.yaml"
api = yaml.safe_load(api_path.read_text(encoding="utf-8"))
check(str(api.get("openapi", "")).startswith("3.1"), "OpenAPI version is 3.1")


def resolve(ref):
    if ref.startswith("#/"):
        node = api
        for part in ref[2:].split("/"):
            node = node[part]
        return node
    target = ROOT / ref.split("#")[0]
    if not target.exists():
        raise KeyError(ref)
    return load_json(target)


def walk(node, where="$"):
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "$ref":
                try:
                    resolve(value)
                except KeyError:
                    check(False, f"unresolved $ref {value} at {where}")
            else:
                walk(value, f"{where}.{key}")
    elif isinstance(node, list):
        for i, value in enumerate(node):
            walk(value, f"{where}[{i}]")


before = len(errors)
walk(api)
check(len(errors) == before, "all $ref in OpenAPI resolve")

for name, schema in api["components"]["schemas"].items():
    try:
        Draft202012Validator.check_schema(schema)
    except Exception as exc:  # noqa: BLE001
        check(False, f"component schema {name}: {exc}")
check(len(errors) == before, f"{len(api['components']['schemas'])} component schemas are valid JSON Schema")

for path, ops in api["paths"].items():
    needed = set(re.findall(r"\{(\w+)\}", path))
    for method, op in ops.items():
        params = [resolve(p["$ref"]) if "$ref" in p else p for p in op.get("parameters", [])]
        declared = {p["name"] for p in params if p.get("in") == "path"}
        check(needed == declared, f"{method.upper()} {path} path params {sorted(needed)}")
        check(bool(op.get("responses")), f"{method.upper()} {path} has responses")
        # BT-06.04.05 API Documentation: every operation is documented for readers of the rendered reference
        check(bool(op.get("summary")) and bool(op.get("tags")), f"{method.upper()} {path} has a summary and a tag")

codes = load_json(ROOT / "error-codes.json")["codes"]
names = [c["code"] for c in codes]
check(len(names) == len(set(names)), f"error-codes.json: {len(names)} unique codes")
check(all(re.fullmatch(r"BT-[A-Z]{3}-[0-9]{4}", n) for n in names), "error-codes.json: codes match BT-XXX-0000")
check(all(400 <= c["http_status"] <= 599 and c["title"] for c in codes), "error-codes.json: error statuses and titles")

# The shared .btpkg library (07-SHARED/shared-sdk/btpkg) ships a copy of the model-package schema.
copy_path = ROOT.parent / "shared-sdk" / "btpkg" / "src" / "biotensor_package" / "model-package.schema.json"
check(copy_path.read_bytes() == (ROOT / "model-package.schema.json").read_bytes(),
      "shared-sdk/btpkg schema copy equals model-package.schema.json")

print(f"\n{'FAILED' if errors else 'OK'}: {len(errors)} problem(s)")
sys.exit(1 if errors else 0)
