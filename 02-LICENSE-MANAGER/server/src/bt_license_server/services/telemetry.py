"""Opt-in telemetry (BT-06.01.14). 00-MASTER/architecture/DATA_FLOW.md: only when the user opts in, never images,
file names or class names.

The server accepts a fixed list of events whose values are fixed words (or a BIOTENSOR error code), so nothing a
customer typed or named can arrive here. It keeps daily counters only. Active installations are counted with
sha256(day + install id): the same installation cannot be followed from one day to the next, and those rows are
deleted after INSTALL_RETENTION. No IP address or account is stored with telemetry.
"""
from __future__ import annotations

import hashlib
import re
from datetime import date, timedelta
from typing import Any

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from .. import errors
from ..context import AppContext
from ..errors import ProblemError
from ..models import TelemetryDaily, TelemetryInstall

INSTALL_RETENTION = timedelta(days=90)
COUNTER_RETENTION = timedelta(days=730)
MAX_RANGE_DAYS = 366
ERROR_CODE = re.compile(r"^BT-[A-Z]{2,5}-[0-9]{4}$")

# event -> allowed values ("" = the event has no value). Adding an event needs a privacy review (docs/TELEMETRY.md §4).
EVENTS: dict[str, tuple[str, ...]] = {
    "app_started": ("",),
    "project_created": ("",),
    "dataset_imported": ("1-99", "100-999", "1000-9999", "10000+"),       # size bucket only
    "annotation_session": ("",),
    "auto_label_used": ("",),
    "training_started": ("detection", "classification", "segmentation"),
    "training_finished": ("ok", "failed", "cancelled"),
    "export": ("onnx", "openvino", "tensorrt", "btpkg"),
    "runtime_started": ("",),
    "inference_session": ("cpu", "gpu"),
    "update_check": ("",),
    "error": ("code",),                                                    # value = a BT error code, see ERROR_CODE
}


def _check_value(event: str, value: str) -> str:
    allowed = EVENTS.get(event)
    if allowed is None:
        raise ProblemError(errors.VALIDATION, f"unknown event {event!r}")
    if event == "error":
        if not ERROR_CODE.match(value):
            raise ProblemError(errors.VALIDATION, "error value must be a BIOTENSOR error code such as BT-FRG-1001")
        return value
    if value not in allowed:
        raise ProblemError(errors.VALIDATION, f"value of {event} must be one of {list(allowed)}")
    return value


def _insert(session: Session):
    """INSERT with ON CONFLICT for the database in use (PostgreSQL in production, SQLite in tests / local)."""
    if session.get_bind().dialect.name == "postgresql":
        from sqlalchemy.dialects.postgresql import insert
    else:
        from sqlalchemy.dialects.sqlite import insert
    return insert


def record(ctx: AppContext, session: Session, *, install_id: str, product: str, app_version: str, os: str,
           events: list[dict[str, Any]]) -> dict[str, Any]:
    day = ctx.now().date().isoformat()
    rows: dict[tuple[str, str], int] = {}
    for e in events:
        key = (e["name"], _check_value(e["name"], e.get("value") or ""))
        rows[key] = rows.get(key, 0) + e["count"]
    # One atomic upsert per counter (sorted, so concurrent reports lock rows in the same order): two devices
    # sending the first event of a day at the same time must both be counted, not end in an IntegrityError (BT-06.02.08).
    insert = _insert(session)
    for (event, value), count in sorted(rows.items()):
        stmt = insert(TelemetryDaily).values(day=day, product=product, app_version=app_version, os=os, event=event,
                                             value=value, count=count)
        session.execute(stmt.on_conflict_do_update(
            index_elements=["day", "product", "app_version", "os", "event", "value"],
            set_={"count": TelemetryDaily.count + stmt.excluded.count}))
    h = hashlib.sha256(f"{day}:{install_id}".encode()).hexdigest()
    session.execute(insert(TelemetryInstall).values(day=day, install_hash=h, product=product)
                    .on_conflict_do_nothing(index_elements=["day", "install_hash"]))
    session.flush()
    return {"accepted": sum(rows.values())}


def purge(ctx: AppContext, session: Session) -> tuple[int, int]:
    """Called by the privacy retention job."""
    today = ctx.now().date()
    installs = session.execute(delete(TelemetryInstall).where(
        TelemetryInstall.day < (today - INSTALL_RETENTION).isoformat())).rowcount
    counters = session.execute(delete(TelemetryDaily).where(
        TelemetryDaily.day < (today - COUNTER_RETENTION).isoformat())).rowcount
    return installs, counters


def summary(ctx: AppContext, session: Session, *, date_from: date | None, date_to: date | None,
            product: str | None) -> dict[str, Any]:
    date_to = date_to or ctx.now().date()
    date_from = date_from or date_to - timedelta(days=29)
    if date_from > date_to or (date_to - date_from).days >= MAX_RANGE_DAYS:
        raise ProblemError(errors.VALIDATION, f"from must be before to and the range at most {MAX_RANGE_DAYS} days")
    lo, hi = date_from.isoformat(), date_to.isoformat()
    d = select(TelemetryDaily).where(TelemetryDaily.day >= lo, TelemetryDaily.day <= hi)
    i = select(TelemetryInstall).where(TelemetryInstall.day >= lo, TelemetryInstall.day <= hi)
    if product:
        d, i = d.where(TelemetryDaily.product == product), i.where(TelemetryInstall.product == product)
    sub = d.subquery()
    by_event = session.execute(select(sub.c.event, sub.c.value, func.sum(sub.c.count))
                               .group_by(sub.c.event, sub.c.value).order_by(func.sum(sub.c.count).desc())).all()
    by_version = session.execute(select(sub.c.product, sub.c.app_version, sub.c.os, func.sum(sub.c.count))
                                 .where(sub.c.event == "app_started")
                                 .group_by(sub.c.product, sub.c.app_version, sub.c.os)
                                 .order_by(func.sum(sub.c.count).desc())).all()
    isub = i.subquery()
    per_day = dict(session.execute(select(isub.c.day, func.count()).group_by(isub.c.day)).all())
    days = [(date_from + timedelta(days=n)).isoformat() for n in range((date_to - date_from).days + 1)]
    return {"from": lo, "to": hi, "product": product,
            "active_installs": [{"day": day, "installs": per_day.get(day, 0)} for day in days],
            "by_event": [{"event": e, "value": v, "count": int(c)} for e, v, c in by_event],
            "app_starts_by_version": [{"product": p, "app_version": v, "os": o, "count": int(c)} for p, v, o, c in by_version],
            "note": "installs are counted per day and cannot be added up across days"}
