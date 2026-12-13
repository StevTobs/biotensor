"""Admin dashboard files are served with a strict CSP and use only safe DOM APIs (BT-03.01.37, XSS)."""
from __future__ import annotations

import re
from pathlib import Path

from fastapi.testclient import TestClient

from bt_license_server.app import create_app
from bt_license_server.config import _repo_path

from ..conftest import make_ctx

DASH = Path(__file__).resolve().parents[2] / "admin-dashboard"


def test_dashboard_served_with_csp(tmp_path):
    ctx = make_ctx(tmp_path)
    object.__setattr__(ctx.settings, "admin_static_dir", DASH)
    object.__setattr__(ctx.settings, "design_system_dir", _repo_path("07-SHARED", "design-system"))
    with TestClient(create_app(ctx=ctx)) as c:
        r = c.get("/admin/")
        assert r.status_code == 200 and "BIOTENSOR License Admin" in r.text
        csp = r.headers["content-security-policy"]
        assert "script-src 'self'" in csp and "unsafe-inline" not in csp
        assert c.get("/design-system/tokens/tokens.css").status_code == 200
        assert c.get("/design-system/components/components.css").status_code == 200
        assert c.get("/design-system/DESIGN_SYSTEM.md").status_code == 404  # only CSS folders are exposed
        assert c.get("/", follow_redirects=False).headers["location"] == "/admin/"


def test_dashboard_has_no_inline_script_or_html_injection():
    html = (DASH / "index.html").read_text(encoding="utf-8")
    js = (DASH / "app.js").read_text(encoding="utf-8")
    assert not re.search(r"<script(?![^>]*\bsrc=)", html)  # every script is external
    assert " style=" not in html and not re.search(r"\son[a-z]+=", html)
    for bad in ("innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function"):
        assert bad not in js, bad
    assert "localStorage" not in js  # nothing persistent in the browser
