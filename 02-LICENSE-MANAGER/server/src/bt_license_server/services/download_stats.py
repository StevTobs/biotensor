"""Download statistics for the admin console (BT-06.01.06).

Counts only: how many installers were downloaded, per product / version / day, week or month, how many different
people, and how many download links were created against how many were used. No email or name leaves this module.
Downloads of an anonymised account are deleted by retention (Privacy 6), so old numbers can go down slightly.
Grouping is done in Python so it works the same on SQLite and PostgreSQL; the range is capped at 366 days.
"""
from __future__ import annotations

import csv
import io
from collections import Counter
from datetime import UTC, date, datetime, time, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import errors
from ..context import AppContext
from ..errors import ProblemError
from ..models import Download, DownloadToken
from .admin import _csv_safe

MAX_DAYS = 366
GROUPS = ("day", "week", "month")


def _bucket(dt: datetime, group: str) -> str:
    d = dt.astimezone(UTC).date()
    if group == "day":
        return d.isoformat()
    if group == "week":  # ISO week, labelled by its Monday
        return (d - timedelta(days=d.weekday())).isoformat()
    return d.replace(day=1).isoformat()[:7]


def _range(ctx: AppContext, date_from: date | None, date_to: date | None) -> tuple[datetime, datetime, date, date]:
    today = ctx.now().astimezone(UTC).date()
    date_to = date_to or today
    date_from = date_from or (date_to - timedelta(days=29))
    if date_from > date_to:
        raise ProblemError(errors.VALIDATION, "from must not be after to")
    if (date_to - date_from).days + 1 > MAX_DAYS:
        raise ProblemError(errors.VALIDATION, f"range must be at most {MAX_DAYS} days")
    start = datetime.combine(date_from, time.min, UTC)
    end = datetime.combine(date_to + timedelta(days=1), time.min, UTC)
    return start, end, date_from, date_to


def _all_buckets(date_from: date, date_to: date, group: str) -> list[str]:
    out, d = [], date_from
    while d <= date_to:
        b = _bucket(datetime.combine(d, time.min, UTC), group)
        if not out or out[-1] != b:
            out.append(b)
        d += timedelta(days=1)
    return out


def stats(ctx: AppContext, session: Session, *, date_from: date | None, date_to: date | None,
          product: str | None, group: str | None) -> dict[str, Any]:
    group = group or "day"
    if group not in GROUPS:
        raise ProblemError(errors.VALIDATION, f"group must be one of {', '.join(GROUPS)}")
    start, end, d_from, d_to = _range(ctx, date_from, date_to)
    q = select(Download.product, Download.version, Download.user_id, Download.created_at).where(
        Download.created_at >= start, Download.created_at < end)
    links_q = select(DownloadToken.product, DownloadToken.used_at).where(
        DownloadToken.expires_at >= start, DownloadToken.expires_at < end + timedelta(days=2))
    if product:
        q = q.where(Download.product == product)
        links_q = links_q.where(DownloadToken.product == product)
    rows = session.execute(q).all()
    series: dict[str, int] = dict.fromkeys(_all_buckets(d_from, d_to, group), 0)
    by_product: Counter[str] = Counter()
    by_version: Counter[tuple[str, str]] = Counter()
    for r in rows:
        series[_bucket(r.created_at, group)] = series.get(_bucket(r.created_at, group), 0) + 1
        by_product[r.product] += 1
        by_version[(r.product, r.version)] += 1
    links = session.execute(links_q).all()
    return {
        "from": d_from.isoformat(), "to": d_to.isoformat(), "group": group, "product": product,
        "total": len(rows), "unique_users": len({r.user_id for r in rows}),
        "links_created": len(links), "links_used": sum(1 for lk in links if lk.used_at is not None),
        "series": [{"period": k, "downloads": v} for k, v in series.items()],
        "by_product": [{"product": p, "downloads": n} for p, n in by_product.most_common()],
        "by_version": [{"product": p, "version": v, "downloads": n} for (p, v), n in by_version.most_common()],
    }


def stats_csv(ctx: AppContext, session: Session, **kw: Any) -> str:
    data = stats(ctx, session, **kw)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["section", "period_or_product", "version", "downloads"])
    for s in data["series"]:
        w.writerow(["period", s["period"], "", s["downloads"]])
    for v in data["by_version"]:
        w.writerow(["version", _csv_safe(v["product"]), _csv_safe(v["version"]), v["downloads"]])
    w.writerow(["summary", "total", "", data["total"]])
    w.writerow(["summary", "unique_users", "", data["unique_users"]])
    w.writerow(["summary", "links_created", "", data["links_created"]])
    w.writerow(["summary", "links_used", "", data["links_used"]])
    return buf.getvalue()
