"""Support tickets (BT-06.01.09). Synthetic data only (example.com, "Sample")."""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select

from bt_license_server.models import AuditLog, EmailOutbox, User
from bt_license_server.services import privacy

MY = "/v1/support/tickets"
ADMIN = "/v1/admin/tickets"


def _open(api, auth, subject: str = "Sample: export fails", key: str | None = None, **extra):
    headers = {**auth, **({"Idempotency-Key": key} if key else {})}
    return api.c.post(MY, headers=headers, json={"subject": subject, "category": "bug", "product": "vision-forge",
                                                 "body": "ตัวอย่าง: กด export แล้วค้าง", **extra})


def _audit(api, tid: int) -> list[str]:
    with api.ctx.db.session() as s:
        rows = s.execute(select(AuditLog).where(AuditLog.target_type == "ticket", AuditLog.target_id == str(tid))
                         .order_by(AuditLog.id)).scalars()
        return [a.action for a in rows]


def test_customer_opens_and_staff_answers(api):
    email, auth = api.user()
    r = _open(api, auth)
    assert r.status_code == 201, r.text
    t = r.json()
    assert t["status"] == "open" and t["number"] == f"T-{t['ticket_id']:06d}" and len(t["messages"]) == 1
    assert api.c.get(MY, headers=auth).json()["items"][0]["ticket_id"] == t["ticket_id"]

    csrf = api.admin_login("bt_support")
    lst = api.c.get(ADMIN, params={"status": "active"}).json()
    assert lst["total"] == 1 and lst["items"][0]["customer"]["email"] == email
    note = api.c.post(f"{ADMIN}/{t['ticket_id']}/messages", headers=csrf,
                      json={"body": "internal: check GPU driver (sample)", "internal": True})
    assert note.status_code == 201 and note.json()["status"] == "open"  # a note does not change status
    reply = api.c.post(f"{ADMIN}/{t['ticket_id']}/messages", headers=csrf, json={"body": "ลองอัปเดตไดรเวอร์ (ตัวอย่าง)"})
    d = reply.json()
    assert d["status"] == "pending_customer" and d["assignee_id"] is not None and len(d["messages"]) == 3
    assert [m["internal"] for m in d["messages"]] == [False, True, False]

    # the customer never sees the internal note or staff names
    mine = api.c.get(f"{MY}/{t['ticket_id']}", headers=auth).json()
    assert [m["from"] for m in mine["messages"]] == ["customer", "support"]
    assert "internal" not in str(mine) and "GPU driver" not in str(mine) and "Sample Staff" not in str(mine)
    # mail notification: link only, no message text
    with api.ctx.db.session() as s:
        mail = s.execute(select(EmailOutbox).where(EmailOutbox.to_addr == email)
                         .order_by(EmailOutbox.id.desc())).scalars().first()
    assert t["number"] in mail.subject and "ไดรเวอร์" not in mail.body and f"ticket={t['ticket_id']}" in mail.body

    # customer answers: back to open
    r = api.c.post(f"{MY}/{t['ticket_id']}/messages", headers=auth, json={"body": "ยังค้างอยู่ (ตัวอย่าง)"})
    assert r.status_code == 201 and r.json()["status"] == "open"
    assert _audit(api, t["ticket_id"]) == ["ticket.create", "ticket.reply", "ticket.reply", "ticket.customer_reply"]
    with api.ctx.db.session() as s:  # bodies are not copied into the audit log
        details = [a.detail for a in s.execute(select(AuditLog).where(AuditLog.target_type == "ticket")).scalars()]
    assert "ตัวอย่าง" not in str(details)


def test_status_priority_assignee_and_concurrency(api):
    _, auth = api.user()
    t = _open(api, auth).json()
    csrf = api.admin_login("bt_admin")
    d = api.c.get(f"{ADMIN}/{t['ticket_id']}").json()
    handler = d["handlers"][0]["user_id"]
    r = api.c.patch(f"{ADMIN}/{t['ticket_id']}", headers=csrf,
                    json={"row_version": d["row_version"], "priority": "urgent", "assignee_id": handler})
    assert r.status_code == 200 and r.json()["priority"] == "urgent" and r.json()["assignee_id"] == handler
    stale = api.c.patch(f"{ADMIN}/{t['ticket_id']}", headers=csrf, json={"row_version": d["row_version"], "status": "resolved"})
    assert stale.status_code == 409
    v = r.json()["row_version"]
    same = api.c.patch(f"{ADMIN}/{t['ticket_id']}", headers=csrf, json={"row_version": v, "priority": "urgent"})
    assert same.json()["row_version"] == v  # nothing changed: no new version, no audit
    # only staff who can handle tickets can be assignees
    sales_email, _ = api.staff("bt_sales")
    with api.ctx.db.session() as s:
        sales_id = str(s.execute(select(User.id).where(User.email == sales_email)).scalar_one())
    bad = api.c.patch(f"{ADMIN}/{t['ticket_id']}", headers=csrf, json={"row_version": v, "assignee_id": sales_id})
    assert bad.status_code == 400
    closed = api.c.patch(f"{ADMIN}/{t['ticket_id']}", headers=csrf, json={"row_version": v, "status": "closed"}).json()
    assert closed["status"] == "closed"
    assert api.c.post(f"{MY}/{t['ticket_id']}/messages", headers=auth, json={"body": "x"}).status_code == 409
    assert api.c.post(f"{ADMIN}/{t['ticket_id']}/messages", headers=csrf, json={"body": "x"}).status_code == 409
    assert api.c.patch(f"{ADMIN}/{t['ticket_id']}", headers=csrf,
                       json={"row_version": closed["row_version"], "priority": "low"}).status_code == 409
    reopened = api.c.patch(f"{ADMIN}/{t['ticket_id']}", headers=csrf,
                           json={"row_version": closed["row_version"], "status": "open"})
    assert reopened.status_code == 200
    assert _audit(api, t["ticket_id"]).count("ticket.update") == 3


def test_idempotent_create_and_reply(api):
    _, auth = api.user()
    key = str(uuid.uuid4())
    a, b = _open(api, auth, key=key), _open(api, auth, key=key)
    assert a.status_code == b.status_code == 201 and a.json()["ticket_id"] == b.json()["ticket_id"]
    assert api.c.get(MY, headers=auth).json()["total"] == 1
    assert _open(api, auth, subject="different", key=key).status_code == 422
    assert _open(api, auth, key="not-a-uuid").status_code == 400
    tid = a.json()["ticket_id"]
    k2 = str(uuid.uuid4())
    for _ in range(2):
        r = api.c.post(f"{MY}/{tid}/messages", headers={**auth, "Idempotency-Key": k2}, json={"body": "once (sample)"})
        assert r.status_code == 201
    assert len(api.c.get(f"{MY}/{tid}", headers=auth).json()["messages"]) == 2
    csrf = api.admin_login("bt_support")
    k3 = str(uuid.uuid4())
    for _ in range(2):
        api.c.post(f"{ADMIN}/{tid}/messages", headers={**csrf, "Idempotency-Key": k3}, json={"body": "once"})
    assert len(api.c.get(f"{ADMIN}/{tid}").json()["messages"]) == 3


def test_customers_only_see_their_own_tickets(api):
    _, a = api.user()
    _, b = api.user()
    t = _open(api, a).json()
    assert api.c.get(f"{MY}/{t['ticket_id']}", headers=b).status_code == 404
    assert api.c.post(f"{MY}/{t['ticket_id']}/messages", headers=b, json={"body": "x"}).status_code == 404
    assert api.c.get(MY, headers=b).json()["total"] == 0
    assert api.c.get(f"{MY}/T-{t['ticket_id']:06d}", headers=a).status_code == 200
    assert api.c.get(f"{MY}/abc", headers=a).status_code == 404
    assert api.c.get(MY).status_code == 401
    assert _open(api, {}).status_code == 401


def test_unverified_and_organization_rules(api):
    email, auth = api.user()
    with api.ctx.db.session() as s:  # e.g. the address was changed and not re-verified yet
        s.execute(select(User).where(User.email == email)).scalar_one().email_verified_at = None
    assert _open(api, auth).status_code == 403
    _, auth = api.user()
    assert _open(api, auth, organization_id=str(uuid.uuid4())).status_code == 404


@pytest.mark.parametrize("body", [
    {"subject": "", "category": "bug", "body": "x"},
    {"subject": "   ", "category": "bug", "body": "x"},
    {"subject": "s", "category": "billing", "body": "x"},
    {"subject": "s", "category": "bug", "body": ""},
    {"subject": "s", "category": "bug", "body": "x" * 10001},
    {"subject": "x" * 201, "category": "bug", "body": "x"},
    {"subject": "s", "category": "bug", "body": "a\x00b"},
    {"subject": "s", "category": "bug", "body": "x", "attachment": "dataset.zip"},
    {"subject": "s", "category": "bug", "body": "x", "product": "tgts"},
])
def test_create_validation(api, body):
    _, auth = api.user()
    assert api.c.post(MY, headers=auth, json=body).status_code == 400


def test_staff_access_matrix(api):
    _, auth = api.user()
    tid = _open(api, auth).json()["ticket_id"]
    assert api.c.get(ADMIN).status_code == 401
    assert api.c.get(ADMIN, headers=auth).status_code == 401  # customer token is not an admin session
    csrf = api.admin_login("bt_sales")
    assert api.c.get(ADMIN).status_code == 200 and api.c.get(f"{ADMIN}/{tid}").status_code == 200
    assert api.c.post(f"{ADMIN}/{tid}/messages", headers=csrf, json={"body": "x"}).status_code == 403
    assert api.c.patch(f"{ADMIN}/{tid}", headers=csrf, json={"row_version": 1, "priority": "low"}).status_code == 403
    csrf = api.admin_login("bt_support")
    assert api.c.post(f"{ADMIN}/{tid}/messages", json={"body": "x"}).status_code == 403  # no CSRF token
    assert api.c.get(f"{ADMIN}/999999").status_code == 404
    assert api.c.patch(f"{ADMIN}/{tid}", headers=csrf, json={"row_version": 1, "status": None}).status_code == 400


def test_search_filters_and_special_characters(api):
    _, a = api.user()
    _, b = api.user()
    t1 = _open(api, a, subject="Sample 100% CPU").json()
    _open(api, b, subject="Sample license_key question", category="license")
    api.admin_login("bt_support")
    def q(**p):
        return api.c.get(ADMIN, params=p).json()
    assert q(q="100%")["total"] == 1 and q(q="%")["total"] == 1 and q(q="_")["total"] == 1
    assert q(q="'; DROP TABLE support_tickets; --")["total"] == 0
    assert q(q=f"T-{t1['ticket_id']:06d}")["items"][0]["ticket_id"] == t1["ticket_id"]
    assert q(category="license")["total"] == 1 and q(assignee="none")["total"] == 2 and q(assignee="me")["total"] == 0
    assert api.c.get(ADMIN, params={"status": "bogus"}).status_code == 400
    assert api.c.get(ADMIN, params={"q": "x" * 101}).status_code == 400


def test_closed_account_hides_personal_data(api):
    email, auth = api.user()
    t = _open(api, auth).json()
    with api.ctx.db.session() as s:
        privacy.close_account(api.ctx, s, email, reason="sample closure")
    api.admin_login("bt_support")
    d = api.c.get(f"{ADMIN}/{t['ticket_id']}").json()
    assert d["customer"]["email"] is None and d["customer"]["name"] is None
    assert email not in str(d) and email not in str(api.c.get(ADMIN).json())
    assert api.c.get(ADMIN, params={"q": email}).json()["total"] == 0


def test_rate_limit(api):
    _, auth = api.user()
    for _ in range(20):
        assert _open(api, auth).status_code == 201
    assert _open(api, auth).status_code == 429


def test_mail_failure_does_not_lose_the_reply(api, monkeypatch):
    from bt_license_server import errors
    from bt_license_server.errors import ProblemError

    _, auth = api.user()
    tid = _open(api, auth).json()["ticket_id"]
    csrf = api.admin_login("bt_support")

    def boom(*a, **k):
        raise ProblemError(errors.MAIL_UNAVAILABLE)
    monkeypatch.setattr(api.ctx.mailer, "send", boom)
    r = api.c.post(f"{ADMIN}/{tid}/messages", headers=csrf, json={"body": "saved anyway (sample)"})
    assert r.status_code == 201 and r.json()["status"] == "pending_customer"


def test_migration_0010_roundtrip_sqlite(tmp_path):
    from sqlalchemy import inspect

    from bt_license_server import migrate
    from bt_license_server.db import make_engine

    url = f"sqlite:///{(tmp_path / 'm.db').as_posix()}"
    migrate.upgrade(url)
    engine = make_engine(url)
    try:
        migrate.downgrade(url, "0009")
        assert not {"support_tickets", "ticket_messages"} & set(inspect(engine).get_table_names())
        migrate.upgrade(url)
        assert {"support_tickets", "ticket_messages"} <= set(inspect(engine).get_table_names())
    finally:
        engine.dispose()
