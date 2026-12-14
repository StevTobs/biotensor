"""users.phone (E.164) and users.line_id — contact details asked at registration.

Both nullable: accounts created before this revision have neither and keep working. The API decides whether
phone is required for new registrations (BT_LICENSE_REGISTER_REQUIRE_PHONE).

Revision ID: 0005
Revises: 0004
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("users") as b:
        b.add_column(sa.Column("phone", sa.String(16), nullable=True))
        b.add_column(sa.Column("line_id", sa.String(50), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("users") as b:
        b.drop_column("line_id")
        b.drop_column("phone")
