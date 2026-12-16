"""telemetry_daily, telemetry_installs — opt-in telemetry aggregates (BT-06.01.14).

New tables only. No column holds an install id, IP address, file name or class name.

Revision ID: 0011
Revises: 0010
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "telemetry_daily",
        sa.Column("day", sa.String(10), primary_key=True),
        sa.Column("product", sa.String(30), primary_key=True),
        sa.Column("app_version", sa.String(40), primary_key=True),
        sa.Column("os", sa.String(10), primary_key=True),
        sa.Column("event", sa.String(40), primary_key=True),
        sa.Column("value", sa.String(40), primary_key=True),
        sa.Column("count", sa.BigInteger, nullable=False),
    )
    op.create_table(
        "telemetry_installs",
        sa.Column("day", sa.String(10), primary_key=True),
        sa.Column("install_hash", sa.String(64), primary_key=True),
        sa.Column("product", sa.String(30), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("telemetry_installs")
    op.drop_table("telemetry_daily")
