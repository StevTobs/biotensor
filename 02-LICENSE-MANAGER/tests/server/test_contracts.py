"""The implementation matches 07-SHARED/api-contracts (BT-03.01 API contract, AGENTS.md: contract changes on every side)."""
from __future__ import annotations

import json
import re
import uuid
from pathlib import Path

import pytest
import yaml
from jsonschema import Draft202012Validator, FormatChecker

from bt_license_server import errors
from bt_license_server.api import routes_admin, routes_public

from ..conftest import Device

CONTRACTS = Path(__file__).resolve().parents[3] / "07-SHARED" / "api-contracts"
UNDOCUMENTED = {"/healthz", "/readyz"}  # operational probes, not part of the public contract


def _openapi() -> dict:
    return yaml.safe_load((CONTRACTS / "license-api.openapi.yaml").read_text(encoding="utf-8"))


def _implemented() -> set[tuple[str, str]]:
    ops = set()
    for router in (routes_public.router, routes_admin.router):
        for route in router.routes:
            path = getattr(route, "path", "")
            if path in UNDOCUMENTED:
                continue
            for method in getattr(route, "methods", set()) - {"HEAD", "OPTIONS"}:
                ops.add((method.lower(), re.sub(r"^/v1", "", path)))
    return ops


def test_every_endpoint_is_in_the_contract_and_vice_versa():
    documented = {(m, p) for p, item in _openapi()["paths"].items() for m in item}
    implemented = _implemented()
    assert implemented - documented == set(), "implemented but not documented"
    assert documented - implemented == set(), "documented but not implemented"


def test_error_codes_file_matches_server():
    doc = json.loads((CONTRACTS / "error-codes.json").read_text(encoding="utf-8"))
    in_file = {(c["code"], c["http_status"], c["title"]) for c in doc["codes"]}
    in_code = {(e.code, e.status, e.title) for e in errors.ALL_CODES}
    assert in_file == in_code


@pytest.fixture
def lease_validator():
    schema = json.loads((CONTRACTS / "license-lease.schema.json").read_text(encoding="utf-8"))
    return Draft202012Validator(schema, format_checker=FormatChecker())


def test_real_leases_match_the_lease_schema(api, lease_validator):
    _, auth = api.user()
    trial = api.activate(auth, api.trial(auth)["license_id"], Device()).json()["lease"]
    csrf = api.admin_login("bt_admin")
    org = api.org_id(auth)
    leases = [trial]
    for product, edition, term in (("vision-forge", "enterprise", "lifetime"), ("vision-runtime", "runtime-pro", "annual"),
                                   ("vision-forge", "professional", "annual")):
        lic = api.c.post("/v1/admin/licenses", headers={**csrf, "Idempotency-Key": str(uuid.uuid4())}, json={
            "organization_id": org, "product": product, "edition": edition, "seats": 1, "term": term}).json()
        leases.append(api.activate(auth, lic["license_id"], Device(), product=product).json()["lease"])
    for lease in leases:
        errs = [e.message for e in lease_validator.iter_errors(lease)]
        assert errs == [], (lease["edition"], errs)
    assert leases[1]["license_expires_at"] is None


def test_catalog_keys_follow_the_contract_pattern(api):
    pattern = re.compile(r"^(forge|runtime)\.[a-z0-9_]+\.[a-z0-9_]+$")
    cat = api.c.get("/v1/catalog").json()
    keys = {k for editions in cat["products"].values() for e in editions.values() for k in e["entitlements"]}
    assert keys and all(pattern.match(k) for k in keys)
    model_pkg = json.loads((CONTRACTS / "model-package.schema.json").read_text(encoding="utf-8"))
    text = json.dumps(model_pkg)
    for key in re.findall(r'"(runtime\.[a-z0-9_.]+)"', text):
        assert key in keys, f"model-package refers to {key}, which the catalog does not define"
