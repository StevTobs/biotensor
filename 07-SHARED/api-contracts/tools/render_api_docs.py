"""BT-06.04.05: render license-api.openapi.yaml as one self-contained HTML reference (no JavaScript, no CDN).

    python 07-SHARED/api-contracts/tools/render_api_docs.py --out api-reference.html   # needs pyyaml

Grouped by tag; each operation shows its summary, description, auth, parameters, request body and responses.
The output is generated: do not edit it by hand, and do not commit it (render it in CI or before publishing).
"""
from __future__ import annotations

import argparse
import html
import json
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
METHODS = ("get", "post", "put", "patch", "delete")
CSS = """body{font:15px/1.55 system-ui,sans-serif;margin:0;background:#070E19;color:#F4F7F6}
main{max-width:1000px;margin:auto;padding:32px}a{color:#39E6B0}h1{margin:0 0 4px}
h2{border-bottom:1px solid #24324a;padding-bottom:6px;margin-top:40px}.op{border:1px solid #24324a;
border-radius:8px;padding:14px 16px;margin:14px 0;background:#0d1726}.m{display:inline-block;min-width:58px;
font:600 12px monospace;padding:2px 6px;border-radius:4px;background:#24324a;text-align:center}.p{font-family:
monospace}table{border-collapse:collapse;width:100%;margin:8px 0}td,th{border:1px solid #24324a;padding:4px 8px;
text-align:left;vertical-align:top;font-size:13px}.d{white-space:pre-wrap;color:#c9d3d0}code,pre{font:12px
monospace}pre{background:#050a12;padding:8px;overflow:auto;border-radius:6px}nav li{margin:2px 0}"""


def esc(v: object) -> str:
    return html.escape(str(v), quote=True)


def schema_text(schema: dict | None) -> str:
    if not schema:
        return ""
    if "$ref" in schema:
        return schema["$ref"].split("/")[-1]
    return json.dumps(schema, ensure_ascii=False)[:600]


def render(api: dict) -> str:
    info = api["info"]
    tags: dict[str, list[tuple[str, str, dict]]] = {}
    for path, item in api["paths"].items():
        for method in METHODS:
            if method in item:
                op = item[method]
                tags.setdefault((op.get("tags") or ["other"])[0], []).append((method, path, op))
    out = [f"<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'><title>{esc(info['title'])} "
           f"{esc(info['version'])}</title><style>{CSS}</style></head><body><main>",
           f"<h1>{esc(info['title'])}</h1><p>Version {esc(info['version'])} · generated from "
           f"license-api.openapi.yaml · base URL: {esc(', '.join(s['url'] for s in api.get('servers', [])))}</p>",
           "<nav><ul>" + "".join(f"<li><a href='#{esc(t)}'>{esc(t)}</a> ({len(ops)})</li>"
                                 for t, ops in sorted(tags.items())) + "</ul></nav>"]
    for tag, ops in sorted(tags.items()):
        out.append(f"<h2 id='{esc(tag)}'>{esc(tag)}</h2>")
        for method, path, op in ops:
            auth = "none" if op.get("security") == [] else ", ".join(
                k for s in op.get("security", api.get("security", [])) for k in s) or "default"
            out.append(f"<section class='op'><span class='m'>{method.upper()}</span> <span class='p'>"
                       f"{esc(path)}</span><p><b>{esc(op.get('summary', ''))}</b></p>")
            if op.get("description"):
                out.append(f"<div class='d'>{esc(op['description'])}</div>")
            out.append(f"<p>Auth: <code>{esc(auth)}</code></p>")
            params = op.get("parameters", [])
            if params:
                rows = "".join(f"<tr><td>{esc(p.get('name', p.get('$ref', '')))}</td><td>{esc(p.get('in', ''))}</td>"
                               f"<td>{'yes' if p.get('required') else ''}</td><td><code>{esc(schema_text(p.get('schema')))}"
                               f"</code></td></tr>" for p in params)
                out.append(f"<table><tr><th>parameter</th><th>in</th><th>required</th><th>schema</th></tr>{rows}</table>")
            body = op.get("requestBody", {}).get("content", {})
            for media, spec in body.items():
                out.append(f"<p>Request <code>{esc(media)}</code></p><pre>{esc(schema_text(spec.get('schema')))}</pre>")
            rows = "".join(f"<tr><td>{esc(code)}</td><td>{esc(r.get('description', r.get('$ref', '').split('/')[-1]))}"
                           f"</td></tr>" for code, r in op.get("responses", {}).items())
            out.append(f"<table><tr><th>status</th><th>response</th></tr>{rows}</table></section>")
    out.append("</main></body></html>")
    return "\n".join(out)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args(argv)
    api = yaml.safe_load((ROOT / "license-api.openapi.yaml").read_text(encoding="utf-8"))
    args.out.write_text(render(api), encoding="utf-8")
    count = sum(1 for item in api["paths"].values() for m in METHODS if m in item)
    print(f"wrote {args.out} ({count} operations)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
