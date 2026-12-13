"""licenses.trial_days — trial length chosen by bt_admin (Lite trial default 90 -> 7 days, owner 2026-12-13).

Trials that were issued before this revision but have not started (starts_at NULL) were promised 90 days when
they were issued. They get trial_days = 90 here so deploying does not silently shorten them; whether to cut them
to 7 days is an owner decision (DECISION_REQUIRED.md F-2), done afterwards with PATCH /admin/licenses/{id}.
Started trials already have a fixed expires_at and are not touched.

Revision ID: 0006
Revises: 0005
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("licenses") as b:
        b.add_column(sa.Column("trial_days", sa.Integer, nullable=True))
    op.execute("UPDATE licenses SET trial_days = 90 WHERE term = 'trial' AND starts_at IS NULL")


def downgrade() -> None:
    with op.batch_alter_table("licenses") as b:
        b.drop_column("trial_days")
