"""BT-06.02.26 Dependency Audit + BT-06.02.27 SBOM for every lockfile in the workspace.

    python 07-SHARED/tools/supply_chain.py --out <folder>             # SBOM + audit, exit 1 on high/critical
    python 07-SHARED/tools/supply_chain.py --out <folder> --sbom-only  # offline: SBOM only

Writes one CycloneDX 1.5 SBOM per component (runtime dependencies only, dev tools excluded) and a summary
`supply-chain-summary.json`. Python lockfiles are audited with pip-audit (PyPI / OSV advisories), npm lockfiles with
`npm audit`. Policy (docs: 00-MASTER/qa/SECURITY_QA.md): high or critical = release blocked, moderate / low =
recorded with a decision. Needs uv and npm on PATH; the audit needs internet, the SBOM does not.
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PYTHON = ["02-LICENSE-MANAGER", "03-VISION-FORGE/engine", "03-VISION-FORGE/host"]
NODE = ["01-WEBSITE", "03-VISION-FORGE/desktop"]
PIP_AUDIT = "pip-audit==2.9.0"
BLOCKING = {"high", "critical"}


def _run(cmd: list[str], cwd: Path) -> subprocess.CompletedProcess[str]:
    exe = shutil.which(cmd[0])
    if exe is None:
        raise SystemExit(f"{cmd[0]} is not on PATH")
    return subprocess.run([exe, *cmd[1:]], cwd=cwd, capture_output=True, text=True, encoding="utf-8",
                          errors="replace", check=False)


def _name(rel: str) -> str:
    return rel.replace("/", "-").lower()


def python_component(rel: str, out: Path, audit: bool) -> dict:
    cwd = ROOT / rel
    sbom = _run(["uv", "export", "--format", "cyclonedx1.5", "--frozen", "--no-dev"], cwd)
    if sbom.returncode:
        return {"component": rel, "error": sbom.stderr.strip()[-500:]}
    path = out / f"sbom-{_name(rel)}.cdx.json"
    path.write_text(sbom.stdout, encoding="utf-8")
    result = {"component": rel, "ecosystem": "pypi", "sbom": path.name,
              "packages": len(json.loads(sbom.stdout).get("components", []))}
    if not audit:
        return result
    with tempfile.TemporaryDirectory() as tmp:
        req = Path(tmp) / "requirements.txt"
        exp = _run(["uv", "export", "--format", "requirements.txt", "--frozen", "--no-dev", "--no-hashes",
                    "--no-emit-workspace", "-o", str(req)], cwd)
        if exp.returncode:
            return {**result, "error": exp.stderr.strip()[-500:]}
        lines = [x for x in req.read_text(encoding="utf-8").splitlines() if x and not x.startswith(("-e", "#", " "))]
        req.write_text("\n".join(lines) + "\n", encoding="utf-8")
        audit_run = _run(["uvx", PIP_AUDIT, "--no-deps", "--disable-pip", "-f", "json", "-r", str(req)], cwd)
    try:
        data = json.loads(audit_run.stdout)
    except json.JSONDecodeError:
        return {**result, "error": (audit_run.stderr or audit_run.stdout).strip()[-500:]}
    vulns = [{"package": d["name"], "version": d["version"], "id": v["id"], "fix": v.get("fix_versions", []),
              "severity": "unknown"} for d in data.get("dependencies", []) for v in d.get("vulns", [])]
    return {**result, "vulnerabilities": vulns}


def node_component(rel: str, out: Path, audit: bool) -> dict:
    cwd = ROOT / rel
    sbom = _run(["npm", "sbom", "--sbom-format", "cyclonedx", "--package-lock-only", "--omit", "dev"], cwd)
    if sbom.returncode:
        return {"component": rel, "error": sbom.stderr.strip()[-500:]}
    path = out / f"sbom-{_name(rel)}.cdx.json"
    path.write_text(sbom.stdout, encoding="utf-8")
    result = {"component": rel, "ecosystem": "npm", "sbom": path.name,
              "packages": len(json.loads(sbom.stdout).get("components", []))}
    if not audit:
        return result
    audit_run = _run(["npm", "audit", "--omit", "dev", "--json"], cwd)
    try:
        data = json.loads(audit_run.stdout)
    except json.JSONDecodeError:
        return {**result, "error": (audit_run.stderr or audit_run.stdout).strip()[-500:]}
    vulns = []
    for name, v in data.get("vulnerabilities", {}).items():
        ids = [x.get("url", "") for x in v.get("via", []) if isinstance(x, dict)] or ["via " + ", ".join(
            x for x in v.get("via", []) if isinstance(x, str))]
        fix = v.get("fixAvailable")
        vulns.append({"package": name, "version": v.get("range", ""), "id": ids[0], "severity": v.get("severity"),
                      "fix": fix if isinstance(fix, bool) else [fix.get("name", ""), fix.get("version", "")]})
    return {**result, "vulnerabilities": vulns}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--sbom-only", action="store_true")
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    audit = not args.sbom_only
    results = [python_component(r, args.out, audit) for r in PYTHON] + [node_component(r, args.out, audit) for r in NODE]
    (args.out / "supply-chain-summary.json").write_text(json.dumps(results, indent=2, ensure_ascii=False) + "\n",
                                                        encoding="utf-8")
    failed = False
    for r in results:
        if "error" in r:
            failed = True
            print(f"ERROR {r['component']}: {r['error']}")
            continue
        vulns = r.get("vulnerabilities", [])
        blocking = [v for v in vulns if v["severity"] in BLOCKING or v["severity"] == "unknown"]
        failed |= bool(blocking)
        state = "sbom only" if not audit else f"{len(vulns)} advisories, {len(blocking)} blocking"
        print(f"{'FAIL' if blocking else 'OK  '} {r['component']}: {r['packages']} packages, {state}")
        for v in vulns:
            print(f"       {v['severity']:<9} {v['package']} {v['version']} {v['id']} fix={v['fix']}")
    print(f"SBOM and summary written to {args.out}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
