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
    empty = tmp_path / "releases.empty.json"  # console releases only; the packaged catalog lists the real 0.1.0
    empty.write_text('{"version": 1, "releases": []}', encoding="utf-8")
    env.env["BT_LICENSE_RELEASES_FILE"] = str(empty)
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


def _login(page, server):
    page.goto(f"{server.url}/admin/")
    page.fill("#login-email", "ops@example.com")
    page.fill("#login-password", PASSWORD)
    page.fill("#login-totp", totp_now(server.totp_secret))
    page.click("#login-form button[type=submit]")
    page.wait_for_selector("#stats .stat")


def test_customer_management_in_browser(server, tmp_path):
    """BT-06.01.01: filter, open, edit, concurrent edit (409), offline / server error, expired session."""
    import sqlite3

    server.register("dana@example.com")  # organization "E2E Sample Org", verified
    assert server.tc("trial", "--email", "dana@example.com").returncode == 0
    import httpx
    assert httpx.post(f"{server.url}/v1/accounts", json={"email": "unverified@example.com", "password": PASSWORD,
                                                         "name": "U", "organization": "Unverified Sample Co",
                                                         "accept_terms_version": "e2e"}).status_code == 202
    shots = Path(os.environ.get("BT_UI_SCREENSHOTS", tmp_path))
    shots.mkdir(parents=True, exist_ok=True)
    with playwright_api.sync_playwright() as p:
        browser = _browser(p)
        context = browser.new_context(viewport={"width": 1366, "height": 900})
        page = context.new_page()
        page.on("dialog", lambda d: (_ for _ in ()).throw(AssertionError(f"unexpected dialog {d.message}")))
        _login(page, server)

        # list + filters
        page.click("[data-view=customers]")
        page.wait_for_selector("#customers-table table")
        assert "E2E Sample Org" in page.inner_text("#customers-table")
        page.select_option("#customers-form [name=verified]", "false")
        page.click("#customers-form button[type=submit]")
        page.wait_for_selector("#customers-table:has-text('Unverified Sample Co')")
        assert "E2E Sample Org" not in page.inner_text("#customers-table")
        assert "verified=false" in page.get_attribute("#customers-csv", "href")
        page.select_option("#customers-form [name=verified]", "")
        page.fill("#customers-form [name=q]", "no such customer %_")
        page.click("#customers-form button[type=submit]")
        page.wait_for_selector("#customers-table:has-text('ไม่พบลูกค้าตามเงื่อนไขที่เลือก')")
        page.fill("#customers-form [name=q]", "")
        page.click("#customers-form button[type=submit]")

        # detail + edit
        page.locator("#customers-table tr[data-clickable]", has_text="E2E Sample Org").first.click()
        page.wait_for_selector("#customer-detail:has-text('dana@example.com')")
        assert "License" in page.inner_text("#customer-detail")
        assert "null" not in page.inner_text("#customer-detail") and "undefined" not in page.inner_text("#customer-detail")
        page.click("#customer-detail button:has-text('แก้ไขข้อมูลลูกค้า')")
        page.fill("#dlg-name", "E2E Sample Org Renamed")
        page.fill("#dlg-notes", "ติดต่อกลับไตรมาสหน้า (ตัวอย่าง)")
        page.click("#dialog-ok")
        page.wait_for_selector("#flash:has-text('บันทึกข้อมูลลูกค้าแล้ว')")
        page.wait_for_selector("#customer-detail:has-text('E2E Sample Org Renamed')")
        assert "ติดต่อกลับไตรมาสหน้า" in page.inner_text("#customer-detail")
        page.screenshot(path=str(shots / "05-customer-detail.png"), full_page=True)

        # someone else saves first: the form gets 409 and reloads, nothing is overwritten
        page.click("#customer-detail button:has-text('แก้ไขข้อมูลลูกค้า')")
        with sqlite3.connect(server.db) as con:
            con.execute("UPDATE organizations SET name = 'Changed elsewhere', version = version + 1 "
                        "WHERE name = 'E2E Sample Org Renamed'")
        page.fill("#dlg-name", "My stale edit")
        page.click("#dialog-ok")
        page.wait_for_selector("#flash:has-text('ถูกเปลี่ยนโดยผู้อื่น')")
        page.wait_for_selector("#customer-detail:has-text('Changed elsewhere')")
        assert "My stale edit" not in page.inner_text("#customer-detail")

        # network drops while saving: Thai message + retry with the same Idempotency-Key
        page.click("#customer-detail button:has-text('แก้ไขข้อมูลลูกค้า')")
        page.fill("#dlg-name", "Saved after reconnect")
        context.set_offline(True)
        page.click("#dialog-ok")
        page.wait_for_selector("#flash:has-text('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้')")
        context.set_offline(False)
        page.click("#flash button:has-text('ลองบันทึกอีกครั้ง')")
        page.wait_for_selector("#flash:has-text('บันทึกข้อมูลลูกค้าแล้ว')")
        page.wait_for_selector("#customer-detail:has-text('Saved after reconnect')")

        # list load while offline, then a server error: message stays, retry recovers
        context.set_offline(True)
        page.click("#customers-form button[type=submit]")
        page.wait_for_selector("#customers-table:has-text('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้')")
        context.set_offline(False)
        page.route("**/v1/admin/customers?*", lambda route: route.fulfill(
            status=500, content_type="application/problem+json",
            body='{"type":"about:blank","title":"Internal error","status":500,"code":"BT-LIC-5500"}'))
        page.click("#customers-table button:has-text('ลองอีกครั้ง')")
        page.wait_for_selector("#customers-table:has-text('เซิร์ฟเวอร์ขัดข้อง')")
        page.unroute("**/v1/admin/customers?*")
        page.click("#customers-table button:has-text('ลองอีกครั้ง')")
        page.wait_for_selector("#customers-table table")
        page.screenshot(path=str(shots / "06-customers.png"), full_page=True)

        # the edit is in the audit log
        page.click("[data-view=audit]")
        page.fill("form[data-search=audit] [name=action]", "customer.")
        page.click("form[data-search=audit] button[type=submit]")
        page.wait_for_selector("#audit-table:has-text('customer.update')")
        assert "ติดต่อกลับ" not in page.inner_text("#audit-table")  # note text is not kept in the audit log

        # session gone (expired / signed out elsewhere): back to the sign-in page
        context.clear_cookies()
        page.click("[data-view=customers]")
        page.wait_for_selector("#login-view:not([hidden])")
        assert "หมดเวลาเข้าใช้งาน" in page.inner_text("#login-error")
        browser.close()


def test_organization_management_in_browser(server, tmp_path):
    """BT-06.01.02: create an organization for an existing account, add a member, change role, remove."""
    server.register("owner@example.com")
    server.register("member@example.com")
    with playwright_api.sync_playwright() as p:
        browser = _browser(p)
        page = browser.new_page(viewport={"width": 1366, "height": 900})
        page.on("dialog", lambda d: (_ for _ in ()).throw(AssertionError(f"unexpected dialog {d.message}")))
        _login(page, server)
        page.click("[data-view=customers]")
        page.wait_for_selector("#customers-table table")

        # unknown owner: clear Thai-wrapped error, nothing created
        page.click("#create-org")
        page.fill("#dlg-name", "Sample Group Farm")
        page.fill("#dlg-owner_email", "nobody@example.com")
        page.click("#dialog-ok")
        page.wait_for_selector("#flash:has-text('ไม่พบข้อมูล')")

        page.click("#create-org")
        page.fill("#dlg-name", "Sample Group Farm")
        page.fill("#dlg-owner_email", "owner@example.com")
        page.click("#dialog-ok")
        page.wait_for_selector("#customer-detail:has-text('Sample Group Farm')")
        assert "owner@example.com" in page.inner_text("#customer-detail")

        page.click("#customer-detail button:has-text('เพิ่มสมาชิก')")
        page.fill("#dlg-email", "member@example.com")
        page.click("#dialog-ok")
        page.wait_for_selector("#customer-detail:has-text('member@example.com')")
        row = page.locator("#customer-detail tr", has_text="member@example.com")
        row.locator("button:has-text('เปลี่ยนเป็นผู้ดูแล')").click()
        page.wait_for_selector("#flash:has-text('เปลี่ยนบทบาทแล้ว')")
        page.wait_for_selector("#customer-detail tr:has-text('member@example.com') :text('ผู้ดูแล')")
        page.locator("#customer-detail tr", has_text="member@example.com").locator("button:has-text('นำออก')").click()
        page.fill("#dlg-confirm", "REMOVE")
        page.click("#dialog-ok")
        page.wait_for_selector("#flash:has-text('นำสมาชิกออกแล้ว')")
        page.wait_for_function("!document.querySelector('#customer-detail').innerText.includes('member@example.com')")
        browser.close()


def test_user_management_in_browser(server, tmp_path):
    """BT-06.01.03: find a customer account, lock it (sign-in refused), unlock it."""
    import httpx

    server.register("lockme@example.com")
    signin = {"email": "lockme@example.com", "password": PASSWORD}
    assert httpx.post(f"{server.url}/v1/auth/token", json=signin).status_code == 200
    with playwright_api.sync_playwright() as p:
        browser = _browser(p)
        page = browser.new_page(viewport={"width": 1366, "height": 900})
        page.on("dialog", lambda d: (_ for _ in ()).throw(AssertionError(f"unexpected dialog {d.message}")))
        _login(page, server)
        page.click("[data-view=users]")
        page.wait_for_selector("#users-table table")
        assert "ops@example.com" not in page.inner_text("#users-table")  # staff are not listed
        page.fill("#users-form [name=q]", "lockme")
        page.click("#users-form button[type=submit]")
        page.locator("#users-table tr[data-clickable]", has_text="lockme@example.com").click()
        page.wait_for_selector("#user-detail:has-text('E2E Sample Org')")
        page.click("#user-detail button:has-text('ล็อกบัญชี')")
        page.fill("#dlg-reason", "UI test sample")
        page.click("#dialog-ok")
        page.wait_for_selector("#flash:has-text('ล็อกบัญชีแล้ว')")
        page.wait_for_selector("#user-detail .bt-badge:has-text('locked')")
        assert httpx.post(f"{server.url}/v1/auth/token", json=signin).status_code == 401
        page.click("#user-detail button:has-text('ปลดล็อก')")
        page.wait_for_selector("#user-detail .bt-badge:has-text('active')")
        assert httpx.post(f"{server.url}/v1/auth/token", json=signin).status_code == 200
        browser.close()


def test_staff_roles_in_browser(server, tmp_path):
    """BT-06.01.04: bt_admin changes another staff member's roles; the matrix is shown."""
    out = server.admin("create-staff", "--email", "helper@example.com", "--name", "Sample Helper", "--role", "bt_support",
                       extra_env={"BT_LICENSE_NEW_STAFF_PASSWORD": PASSWORD}).stdout
    assert "otpauth://" in out
    with playwright_api.sync_playwright() as p:
        browser = _browser(p)
        page = browser.new_page(viewport={"width": 1366, "height": 900})
        page.on("dialog", lambda d: (_ for _ in ()).throw(AssertionError(f"unexpected dialog {d.message}")))
        _login(page, server)
        page.click("[data-view=staff]")
        page.wait_for_selector("#staff-matrix table")
        assert "staff.manage" in page.inner_text("#staff-matrix")
        page.locator("#staff-table tr", has_text="helper@example.com").locator("button").click()
        page.select_option("#dlg-bt_sales", "ให้")
        page.select_option("#dlg-bt_support", "ไม่ให้")
        page.click("#dialog-ok")
        page.wait_for_selector("#flash:has-text('บันทึกบทบาทแล้ว')")
        page.wait_for_selector("#staff-table tr:has-text('helper@example.com'):has-text('bt_sales')")
        assert "bt_support" not in page.locator("#staff-table tr", has_text="helper@example.com").inner_text()
        browser.close()


def test_license_management_in_browser(server, tmp_path):
    """BT-06.01.05: customer -> its licences only, order number edit, history, stale edit refused."""
    import sqlite3

    server.register("lic@example.com")
    assert server.tc("trial", "--email", "lic@example.com").returncode == 0
    import httpx
    assert httpx.post(f"{server.url}/v1/accounts", json={"email": "other@example.com", "password": PASSWORD, "name": "O",
                                                         "organization": "E2E Sample Org Two",
                                                         "accept_terms_version": "e2e"}).status_code == 202
    with playwright_api.sync_playwright() as p:
        browser = _browser(p)
        page = browser.new_page(viewport={"width": 1366, "height": 900})
        page.on("dialog", lambda d: (_ for _ in ()).throw(AssertionError(f"unexpected dialog {d.message}")))
        _login(page, server)
        page.click("[data-view=customers]")
        row = page.locator("#customers-table tr[data-clickable]", has_text="lic@example.com")
        row.locator("button", has_text=re.compile(r"^ออก License$")).click()
        page.fill("#dlg-order_reference", "PO-SAMPLE-1")
        page.click("#dialog-ok")
        page.wait_for_selector("#license-detail:has-text('PO-SAMPLE-1')")
        assert "เฉพาะองค์กร: E2E Sample Org" in page.inner_text("#licenses-org")
        page.wait_for_selector("#licenses-table tr[data-clickable]")
        assert page.locator("#licenses-table tr[data-clickable]").count() == 2  # the trial + the new licence only

        page.click("#license-detail button:has-text('แก้เลขคำสั่งซื้อ')")
        page.fill("#dlg-order_reference", "PO-SAMPLE-2")
        page.click("#dialog-ok")
        page.wait_for_selector("#flash:has-text('บันทึกเลขคำสั่งซื้อแล้ว')")
        page.wait_for_selector("#license-detail:has-text('order_reference')")  # history row
        assert "PO-SAMPLE-2" in page.inner_text("#license-detail")

        # someone else saves the licence first: this edit is refused and the page reloads
        page.click("#license-detail button:has-text('เปลี่ยนจำนวน Seat')")
        with sqlite3.connect(server.db) as con:
            con.execute("UPDATE licenses SET seats = 7, updated_at = '2030-01-01 00:00:00.000001' "
                        "WHERE order_reference = 'PO-SAMPLE-2'")
        page.fill("#dlg-seats", "3")
        page.click("#dialog-ok")
        page.wait_for_selector("#flash:has-text('ถูกแก้ไขโดยผู้อื่น')")
        page.wait_for_selector("#license-detail:has-text('0/7')")
        browser.close()


def test_download_stats_in_browser(server, tmp_path):
    """BT-06.01.06: totals, chart without CSP errors, version table, CSV link follows the filters, offline."""
    import sqlite3
    from datetime import UTC, datetime, timedelta

    server.register("dl@example.com")
    now = datetime.now(UTC).replace(tzinfo=None)
    with sqlite3.connect(server.db) as con:  # synthetic download rows (sample data)
        uid = con.execute("SELECT id FROM users WHERE email = 'dl@example.com'").fetchone()[0]
        for days, version in ((0, "0.1.0"), (0, "0.1.0"), (3, "0.0.9")):
            at = (now - timedelta(days=days)).strftime("%Y-%m-%d %H:%M:%S.%f")
            con.execute("INSERT INTO downloads (user_id, product, version, created_at) VALUES (?, 'vision-forge', ?, ?)",
                        (uid, version, at))
    with playwright_api.sync_playwright() as p:
        browser = _browser(p)
        context = browser.new_context(viewport={"width": 1366, "height": 900})
        page = context.new_page()
        console_errors: list[str] = []
        page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
        _login(page, server)
        page.click("[data-view=downloads]")
        page.wait_for_selector("#downloads-view .chart")
        shots = Path(os.environ.get("BT_UI_SCREENSHOTS", tmp_path))
        shots.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(shots / "downloads.png"), full_page=True)
        text = page.inner_text("#downloads-view")
        assert "ดาวน์โหลดทั้งหมด" in text and "0.0.9" in text and "dl@example.com" not in text
        assert page.locator("#downloads-view .chart__col").count() == 30
        assert page.locator("#downloads-view .chart__bar").last.evaluate("n => n.style.height") == "100%"
        page.select_option("[data-search=downloads] [name=group]", "month")
        page.click("[data-search=downloads] button[type=submit]")
        page.wait_for_selector("#downloads-view figcaption:has-text('รายเดือน')")
        assert "group=month" in page.get_attribute("#downloads-csv", "href")
        page.select_option("[data-search=downloads] [name=product]", "vision-runtime")
        page.click("[data-search=downloads] button[type=submit]")
        page.wait_for_selector("#downloads-view:has-text('ไม่มีการดาวน์โหลดในช่วงนี้')")

        context.set_offline(True)
        page.click("[data-search=downloads] button[type=submit]")
        page.wait_for_selector("#downloads-view .bt-alert--danger")
        context.set_offline(False)
        page.click("#downloads-view button:has-text('ลองอีกครั้ง')")
        page.wait_for_selector("#downloads-view .stats")
        assert not [e for e in console_errors if "Content Security Policy" in e], console_errors
        browser.close()


def test_telemetry_summary_in_browser(server, tmp_path):
    """BT-06.01.14: opt-in counters sent by a (sample) installation show up as aggregates; offline is handled."""
    import uuid

    import httpx

    sample = {"schema_version": 1, "install_id": str(uuid.uuid4()), "product": "vision-forge", "app_version": "1.0.0",
              "os": "windows", "events": [{"name": "app_started"}, {"name": "export", "value": "onnx", "count": 3}]}
    r = httpx.post(f"{server.url}/v1/telemetry", json=sample, timeout=10)
    assert r.status_code == 202, r.text
    with playwright_api.sync_playwright() as p:
        browser = _browser(p)
        context = browser.new_context(viewport={"width": 1366, "height": 900})
        page = context.new_page()
        console_errors: list[str] = []
        page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
        _login(page, server)
        page.click("[data-view=downloads]")
        page.wait_for_selector("#telemetry-view .stats")
        shots = Path(os.environ.get("BT_UI_SCREENSHOTS", tmp_path))
        shots.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(shots / "telemetry.png"), full_page=True)
        text = page.inner_text("#telemetry-view")
        assert "Export โมเดล" in text and "onnx" in text and "1.0.0" in text
        assert sample["install_id"] not in page.content()
        page.select_option("[data-search=downloads] [name=product]", "vision-runtime")
        page.click("[data-search=downloads] button[type=submit]")
        page.wait_for_selector("#telemetry-view:has-text('ยังไม่มีข้อมูลการใช้งาน')")
        context.set_offline(True)
        page.click("[data-search=downloads] button[type=submit]")
        page.wait_for_selector("#downloads-view .bt-alert--danger")
        assert not [e for e in console_errors if "Content Security Policy" in e], console_errors
        browser.close()


def test_release_management_in_browser(server, tmp_path):
    """BT-06.01.07 / 08: register a SAMPLE draft, add the file, publish, see it in /v1/releases and the signed
    update manifest, then withdraw it."""
    import httpx

    sha = "cd" * 32
    with playwright_api.sync_playwright() as p:
        browser = _browser(p)
        page = browser.new_page(viewport={"width": 1366, "height": 900})
        page.on("dialog", lambda d: (_ for _ in ()).throw(AssertionError(f"unexpected dialog {d.message}")))
        _login(page, server)
        page.click("[data-view=releases]")
        page.wait_for_selector("#releases-table:has-text('ยังไม่มีเวอร์ชันที่ลงทะเบียน')")
        page.click("#create-release")
        page.fill("#dlg-version", "1.0.0")
        page.fill("#dlg-release_notes", "SAMPLE: รุ่นทดสอบ (ตัวอย่าง)")
        page.click("#dialog-ok")
        page.wait_for_selector("#release-detail:has-text('ยังไม่มีไฟล์')")
        assert "1.0.0" in page.inner_text("#releases-table")

        page.click("#release-detail button:has-text('เผยแพร่')")
        page.click("#dialog-ok")
        page.wait_for_selector("#flash:has-text('SHA-256')")  # 409: no file yet

        page.click("#release-detail button:has-text('ตั้งค่าไฟล์ตัวติดตั้ง')")
        page.fill("#dlg-file_name", "BIOTENSOR-Forge-1.0.0-Sample.exe")
        page.fill("#dlg-sha256", sha.upper())
        page.fill("#dlg-size", "1048576")
        page.click("#dialog-ok")
        page.wait_for_selector(f"#release-detail:has-text('{sha}')")
        page.click("#release-detail button:has-text('เผยแพร่')")
        page.click("#dialog-ok")
        page.wait_for_selector("#release-detail .bt-badge:has-text('published')")

        rel = httpx.get(f"{server.url}/v1/releases").json()["releases"]
        assert [(r["product"], r["version"]) for r in rel] == [("vision-forge", "1.0.0")]
        m = httpx.get(f"{server.url}/v1/updates/vision-forge", params={"current": "0.9.0"}).json()
        assert m["update_available"] and m["latest"]["files"][0]["sha256"] == sha and m["signature"]

        page.click("#release-detail button:has-text('ถอนเวอร์ชันนี้')")
        page.fill("#dlg-reason", "SAMPLE: ทดสอบการถอน")
        page.click("#dialog-ok")
        page.wait_for_selector("#release-detail .bt-badge:has-text('withdrawn')")
        assert httpx.get(f"{server.url}/v1/releases").json()["releases"] == []
        assert not httpx.get(f"{server.url}/v1/updates/vision-forge", params={"current": "0.9.0"}).json()["update_available"]
        assert page.locator("#release-detail button").count() == 0  # withdrawn is final
        browser.close()


def test_support_tickets_in_browser(server, tmp_path):
    """BT-06.01.09: a customer opens a ticket over the API, support adds a note, answers, closes; offline retry."""
    import httpx

    server.register("tk@example.com")
    token = httpx.post(f"{server.url}/v1/auth/token", json={"email": "tk@example.com", "password": PASSWORD}).json()
    auth = {"Authorization": f"Bearer {token['access_token']}"}
    r = httpx.post(f"{server.url}/v1/support/tickets", headers=auth, json={
        "subject": "SAMPLE: export ค้าง", "category": "bug", "product": "vision-forge", "body": "ตัวอย่าง: export แล้วค้างที่ 90%"})
    assert r.status_code == 201, r.text
    number = r.json()["number"]
    with playwright_api.sync_playwright() as p:
        browser = _browser(p)
        context = browser.new_context(viewport={"width": 1366, "height": 900})
        page = context.new_page()
        page.on("dialog", lambda d: (_ for _ in ()).throw(AssertionError(f"unexpected dialog {d.message}")))
        _login(page, server)
        page.click("[data-view=tickets]")
        page.wait_for_selector(f"#tickets-table:has-text('{number}')")
        assert "tk@example.com" in page.inner_text("#tickets-table")
        page.locator("#tickets-table tr[data-clickable]", has_text=number).click()
        page.wait_for_selector("#ticket-detail:has-text('export แล้วค้าง')")

        page.click("#ticket-detail button:has-text('บันทึกภายใน')")
        page.fill("#dlg-body", "SAMPLE note: ตรวจ log ก่อน")
        page.click("#dialog-ok")
        page.wait_for_selector("#ticket-detail .thread__msg--internal")

        page.click("#ticket-detail button:has-text('ตอบลูกค้า')")
        page.fill("#dlg-body", "SAMPLE: ลองอัปเดตไดรเวอร์")
        page.click("#dialog-ok")
        page.wait_for_selector("#ticket-detail:has-text('รอลูกค้าตอบ')")

        mine = httpx.get(f"{server.url}/v1/support/tickets/{number}", headers=auth).json()
        assert [m["from"] for m in mine["messages"]] == ["customer", "support"] and "ตรวจ log" not in str(mine)

        page.click("#ticket-detail button:has-text('เปลี่ยนสถานะ')")
        page.select_option("#dlg-status", "closed")
        page.select_option("#dlg-priority", "high")
        page.click("#dialog-ok")
        page.wait_for_selector("#ticket-detail button:has-text('เปิด Ticket อีกครั้ง')")
        assert httpx.post(f"{server.url}/v1/support/tickets/{number}/messages", headers=auth,
                          json={"body": "x"}).status_code == 409

        page.select_option("[data-search=tickets] [name=status]", "closed")
        context.set_offline(True)
        page.click("[data-search=tickets] button[type=submit]")
        page.wait_for_selector("#tickets-table .bt-alert--danger")
        context.set_offline(False)
        page.click("#tickets-table button:has-text('ลองอีกครั้ง')")
        page.wait_for_selector(f"#tickets-table:has-text('{number}')")
        browser.close()


def test_audit_log_in_browser(server, tmp_path):
    """BT-06.01.10: filters, CSV link follows the filters and downloads, offline retry."""
    import httpx

    with playwright_api.sync_playwright() as p:
        browser = _browser(p)
        context = browser.new_context(viewport={"width": 1366, "height": 900}, accept_downloads=True)
        page = context.new_page()
        _login(page, server)
        page.click("[data-view=audit]")
        page.wait_for_selector("#audit-table:has-text('admin.login')")
        page.fill("[data-search=audit] [name=action]", "admin.login")
        page.fill("[data-search=audit] [name=actor]", "ops@")
        page.click("[data-search=audit] button[type=submit]")
        page.wait_for_selector("#audit-table:has-text('ops@example.com')")
        href = page.get_attribute("#audit-csv", "href")
        assert "action=admin.login" in href and "actor=ops%40" in href
        with page.expect_download() as dl:
            page.click("#audit-csv")
        assert "admin.login" in Path(dl.value.path()).read_text(encoding="utf-8-sig")
        page.fill("[data-search=audit] [name=actor]", "nobody-sample")
        page.click("[data-search=audit] button[type=submit]")
        page.wait_for_selector("#audit-table:has-text('ไม่พบรายการตามเงื่อนไขที่เลือก')")
        context.set_offline(True)
        page.click("[data-search=audit] button[type=submit]")
        page.wait_for_selector("#audit-table .bt-alert--danger")
        context.set_offline(False)
        page.click("#audit-table button:has-text('ลองอีกครั้ง')")
        page.wait_for_selector("#audit-table:has-text('ไม่พบรายการ')")
        browser.close()
    assert httpx.get(f"{server.url}/v1/admin/reports/audit.csv").status_code == 401


def test_system_status_in_browser(server, tmp_path):
    """BT-06.01.11: checks with icon + word, metrics tiles, refresh, server error shown in Thai."""
    shots = Path(os.environ.get("BT_UI_SCREENSHOTS", tmp_path))
    shots.mkdir(parents=True, exist_ok=True)
    with playwright_api.sync_playwright() as p:
        browser = _browser(p)
        page = browser.new_page(viewport={"width": 1366, "height": 900})
        _login(page, server)
        page.click("[data-view=system]")
        page.wait_for_selector("#system-view .checks")
        assert page.locator("#system-view [data-check]").count() == 5
        assert page.get_attribute("[data-check=database]", "data-status") == "ok"
        assert "✓ ปกติ" in page.inner_text("[data-check=migrations]")
        assert "ms" in page.inner_text("#system-view .stats")
        page.screenshot(path=str(shots / "system.png"), full_page=True)
        page.route("**/v1/admin/system", lambda route: route.fulfill(status=500, body="{}",
                                                                      content_type="application/problem+json"))
        page.click("#system-refresh")
        page.wait_for_selector("#system-view:has-text('เซิร์ฟเวอร์ขัดข้อง')")
        browser.close()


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
