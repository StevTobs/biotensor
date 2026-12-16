"""System status for the admin console (BT-06.01.11). Read-only; no secrets, no customer data.

Each check is ok / warning / critical with a Thai message, so support can see at a glance what to do.
External uptime monitoring (alerts when the whole server is down) is 08-INFRASTRUCTURE/ops/healthcheck.sh.
"""
from __future__ import annotations

import platform
import time
from datetime import timedelta
from typing import Any

from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import func, select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from .. import __version__
from ..context import AppContext, iso
from ..migrate import alembic_config
from ..models import AuditLog, SigningKey, SupportTicket

DB_SLOW_MS = 500
KEY_OLD_DAYS = 365
ERROR_RATE_WARN = 0.02


def _check(name: str, status: str, message: str, **data: Any) -> dict[str, Any]:
    return {"name": name, "status": status, "message": message, **data}


def _safe_count(session: Session, stmt) -> int | None:
    """None instead of a 500 when the table is missing (database behind the program: the page must still load)."""
    try:
        with session.begin_nested():
            return session.execute(stmt).scalar_one()
    except SQLAlchemyError:
        return None


def status(ctx: AppContext, session: Session, metrics: dict[str, Any]) -> dict[str, Any]:
    checks = []
    started = time.perf_counter()
    session.execute(text("SELECT 1"))
    db_ms = round((time.perf_counter() - started) * 1000, 1)
    checks.append(_check("database", "ok" if db_ms < DB_SLOW_MS else "warning",
                         "ฐานข้อมูลตอบปกติ" if db_ms < DB_SLOW_MS else "ฐานข้อมูลตอบช้า ตรวจโหลดของเครื่องฐานข้อมูล",
                         latency_ms=db_ms, backend=session.get_bind().dialect.name))

    current = MigrationContext.configure(session.connection()).get_current_revision()
    head = ScriptDirectory.from_config(alembic_config(ctx.settings.database_url)).get_current_head()
    checks.append(_check("migrations", "ok" if current == head else "critical",
                         "โครงสร้างฐานข้อมูลเป็นรุ่นล่าสุด" if current == head
                         else "โครงสร้างฐานข้อมูลไม่ตรงกับโปรแกรม ต้องรัน migrate", current=current, head=head))

    key = session.execute(select(SigningKey).where(SigningKey.purpose == "lease", SigningKey.status == "active")
                          ).scalar_one_or_none()
    if key is None:
        checks.append(_check("signing_key", "critical", "ไม่มีกุญแจลงลายเซ็นที่ใช้งานได้ ออก lease และ update manifest ไม่ได้"))
    else:
        loadable = True
        try:
            ctx.keyring.load(key.key_id)
        except (FileNotFoundError, ValueError):
            loadable = False
        age = (ctx.now() - key.created_at).days
        st = "critical" if not loadable else ("warning" if age > KEY_OLD_DAYS else "ok")
        msg = ("ไฟล์กุญแจส่วนตัวหายจาก key directory" if not loadable else
               f"กุญแจอายุ {age} วัน ควรวางแผน rotate" if age > KEY_OLD_DAYS else "กุญแจลงลายเซ็นพร้อมใช้งาน")
        checks.append(_check("signing_key", st, msg, key_id=key.key_id, age_days=age))

    mail_ok = bool(ctx.settings.smtp_host)
    checks.append(_check("mail", "ok" if mail_ok else ("critical" if ctx.settings.is_production else "warning"),
                         "ตั้งค่า SMTP แล้ว" if mail_ok else "ยังไม่ได้ตั้งค่า SMTP (อีเมลถูกเก็บในตาราง outbox แทน)"))

    rate = metrics["window_5xx_rate"]
    checks.append(_check("errors", "ok" if rate < ERROR_RATE_WARN else "warning",
                         "อัตรา error ปกติ" if rate < ERROR_RATE_WARN else
                         f"มี server error {metrics['window_5xx']} ครั้งใน {metrics['window_minutes']} นาที ดู log ตาม request id",
                         rate=rate))

    since = ctx.now() - timedelta(hours=24)
    failed_logins = _safe_count(session, select(func.count()).select_from(AuditLog).where(
        AuditLog.action == "account.login_failed", AuditLog.at >= since))
    open_tickets = _safe_count(session, select(func.count()).select_from(SupportTicket).where(
        SupportTicket.status == "open"))
    overall = "critical" if any(c["status"] == "critical" for c in checks) else \
        "warning" if any(c["status"] == "warning" for c in checks) else "ok"
    return {"status": overall, "checked_at": iso(ctx.now()), "version": __version__, "environment": ctx.settings.env,
            "python": platform.python_version(), "checks": checks, "requests": metrics,
            "activity_24h": {"failed_logins": failed_logins}, "open_tickets": open_tickets}
