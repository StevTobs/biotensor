"""releases — application version management and update manifests (BT-06.01.07, BT-06.01.08).

A new table only: nothing references it, so upgrade / downgrade never rebuild an existing table.

Revision ID: 0009
Revises: 0008
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    json_type = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")
    op.create_table(
        "releases",
        sa.Column("id", sa.Uuid, primary_key=True),
        sa.Column("product", sa.String(30), nullable=False),
        sa.Column("version", sa.String(40), nullable=False),
        sa.Column("channel", sa.String(10), nullable=False, server_default="stable"),
        sa.Column("status", sa.String(12), nullable=False, server_default="draft"),
        sa.Column("files", json_type, nullable=False),
        sa.Column("release_notes", sa.Text, nullable=True),
        sa.Column("min_supported_version", sa.String(40), nullable=True),
        sa.Column("withdrawn_reason", sa.String(500), nullable=True),
        sa.Column("row_version", sa.Integer, nullable=False, server_default="1"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("product IN ('vision-forge','vision-runtime')", name="ck_release_product"),
        sa.CheckConstraint("channel IN ('stable','beta')", name="ck_release_channel"),
        sa.CheckConstraint("status IN ('draft','published','withdrawn')", name="ck_release_status"),
    )
    op.create_index("ux_release_product_version", "releases", ["product", "version"], unique=True)


def downgrade() -> None:
    op.drop_index("ux_release_product_version", table_name="releases")
    op.drop_table("releases")
