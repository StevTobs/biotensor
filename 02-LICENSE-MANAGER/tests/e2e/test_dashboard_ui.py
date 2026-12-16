"""Admin dashboard in a real browser (Edge / Chrome via Playwright). Optional: `uv sync --group ui`.

Covers BT-03.01.37–47 from the operator's side, and stored XSS through a customer-controlled name.
"""
from __future__ import annotations

import os
import re
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest

from bt_license_server.security import totp_now

from .test_lifecycle_e2e import PASSWORD, Env

playwright_api = pytest.importorskip("playwright.sync_api")
pytestmark = [pytest.mark.e2e, pytest.mark.ui]

XSS_NAME = '<img src=x onerror="window.__xss=1">Sample XSS Org'


def _browser(p):
    errors = []
    for channel in ("msedge", "chrome"):
        try:
            return p.chromium.launch(channel=channel, headless=True)
        except Exception as exc:  # noqa: BLE001 - try the next installed browser
            errors.append(f"{channel}: {type(exc).__name__}")
    pytest.skip(f"no Edge or Chrome installed ({'; '.join(errors)})")


@pytest.fixture
def server(tmp_path):
    env = Env(tmp_path)
    env.env["BT_LICENSE_ADMIN_STATIC_DIR"] = str(Path(__file__).resolve().parents[2] / "admin-dashboard")
    env.admin("migrate")
    env.admin("keys", "init")
    out = env.admin("create-staff", "--email", "ops@example.com", "--name", "Sample Ops", "--role", "bt_admin",
                    extra_env={"BT_LICENSE_NEW_STAFF_PASSWORD": PASSWORD}).stdout
    env.totp_secret = parse_qs(urlparse(re.search(r"otpauth://\S+", out).group(0)).query)["secret"][0]
    env.start()
    yield env
    env.stop()


def test_operator_workflow_in_browser(server, tmp_path):
    # a customer whose organization name tries to inject HTML
    import httpx

    r = httpx.post(f"{server.url}/v1/accounts", json={"email": "xss@example.com", "password": PASSWORD, "name": "X",
                                                      "organization": XSS_NAME, "accept_terms_version": "e2e"})
    assert r.status_code == 202
    server.register("dana@example.com")
    assert server.tc("trial", "--email", "dana@example.com").returncode == 0

    shots = Path(os.environ.get("BT_UI_SCREENSHOTS", tmp_path))
    shots.mkdir(parents=True, exist_ok=True)
    with playwright_api.sync_playwright() as p:
        browser = _browser(p)
        page = browser.new_page(viewport={"width": 1366, "height": 900})
        console_errors: list[str] = []
        page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
        page.on("dialog", lambda d: (_ for _ in ()).throw(AssertionError(f"unexpected dialog {d.message}")))

        page.goto(f"{server.url}/admin/")
        page.fill("#login-email", "ops@example.com")
        page.fill("#login-password", "wrong-password-123")
        page.fill("#login-totp", "000000")
        page.click("#login-form button[type=submit]")
        page.wait_for_selector("#login-error:has-text('ไม่ถูกต้อง')")
        page.screenshot(path=str(shots / "01-login-error.png"))

        page.fill("#login-password", PASSWORD)
        page.fill("#login-totp", totp_now(server.totp_secret))
        page.click("#login-form button[type=submit]")
        page.wait_for_selector("#stats .stat")
        assert "Trial ทั้งหมด" in page.inner_text("#stats")
        page.screenshot(path=str(shots / "02-overview.png"), full_page=True)

        # customers: the injected name is shown as text, never parsed as HTML
        page.click("[data-view=customers]")
        page.wait_for_selector("#customers-table table")
        assert XSS_NAME in page.inner_text("#customers-table")
        assert page.evaluate("window.__xss") is None
        assert page.locator("#customers-table img").count() == 0

        # licences: open the trial, suspend with a reason through the dialog
        page.click("[data-view=licenses]")
        page.wait_for_selector("#licenses-table tr[data-clickable]")
        page.locator("#licenses-table tr[data-clickable]", has_text="E2E Sample Org").first.click()
        page.wait_for_selector("#license-detail:has-text('forge.workflow.max_ai_nodes = 2')")
        page.click("#license-detail button:has-text('ระงับชั่วคราว')")
        page.fill("#dlg-reason", "UI test sample")
        page.click("#dialog-ok")
        page.wait_for_selector("#license-detail .bt-badge:has-text('suspended')")
        page.screenshot(path=str(shots / "03-license-detail.png"), full_page=True)

        # the desktop client sees the suspension at its next refresh
        assert server.tc("refresh").returncode == 2

        # audit log shows who did it
        page.click("[data-view=audit]")
        page.wait_for_selector("#audit-table table")
        text = page.inner_text("#audit-table")
        assert "license.update" in text and "ops@example.com" in text
        page.screenshot(path=str(shots / "04-audit.png"), full_page=True)

        # products: read-only catalog, no prices
        page.click("[data-view=products]")
        page.wait_for_selector("#products-view table")
        assert "forge.workflow.max_ai_nodes" in page.inner_text("#products-view")
        assert "price" not in page.content().lower() and "฿" not in page.content()

        page.click("#logout")
        page.wait_for_selector("#login-view:not([hidden])")
        browser.close()
    assert not [e for e in console_errors if "401" not in e], console_errors


def test_issue_education_licence_in_browser(server, tmp_path):
    """Education (owner 2026-12-16): staff pick the end date; the licence gets Professional features."""
    server.register("edu@example.com")
    shots = Path(os.environ.get("BT_UI_SCREENSHOTS", tmp_path))
    shots.mkdir(parents=True, exist_ok=True)
    with playwright_api.sync_playwright() as p:
        browser = _browser(p)
        page = browser.new_page(viewport={"width": 1366, "height": 900})
        console_errors: list[str] = []
        page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
        page.goto(f"{server.url}/admin/")
        page.fill("#login-email", "ops@example.com")
        page.fill("#login-password", PASSWORD)
        page.fill("#login-totp", totp_now(server.totp_secret))
        page.click("#login-form button[type=submit]")
        page.wait_for_selector("#stats .stat")

        page.click("[data-view=customers]")
        page.wait_for_selector("#customers-table table")
        row = page.locator("#customers-table tr", has_text="edu@example.com").first
        row.locator("button:has-text('ออก License Education')").click()
        end = page.get_attribute("#dlg-expires_at", "max")  # the longest the dialog allows (just under 1 year)
        page.fill("#dlg-expires_at", end)
        page.fill("#dlg-seats", "5")
        page.fill("#dlg-order_reference", "Sample course 2027-01")
        page.click("#dialog-ok")
        page.wait_for_selector("#license-detail:has-text('education · fixed')")
        detail = page.inner_text("#license-detail")
        assert "0/5" in detail and "forge.export.tensorrt = true" in detail and "forge.export.hailo = false" in detail
        page.screenshot(path=str(shots / "05-education-issued.png"), full_page=True)

        page.click("#license-detail button:has-text('เปลี่ยนวันสิ้นสุด')")
        page.fill("#dlg-expires_at", page.get_attribute("#dlg-expires_at", "min"))
        page.fill("#dlg-reason", "UI test sample: course ends early")
        page.click("#dialog-ok")
        page.wait_for_selector("#flash:has-text('บันทึกแล้ว')")
        browser.close()
    assert not [e for e in console_errors if "401" not in e], console_errors
