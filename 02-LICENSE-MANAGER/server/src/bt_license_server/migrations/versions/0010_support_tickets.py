"""support_tickets, ticket_messages — support tickets (BT-06.01.09).

New tables only (no change to existing ones), so upgrade / downgrade never rebuild a table.

Revision ID: 0010
Revises: 0009
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None

BIGINT = sa.BigInteger().with_variant(sa.Integer(), "sqlite")


def upgrade() -> None:
    op.create_table(
        "support_tickets",
        sa.Column("id", BIGINT, primary_key=True, autoincrement=True),
        sa.Column("organization_id", sa.Uuid, sa.ForeignKey("organizations.id"), nullable=False),
        sa.Column("created_by", sa.Uuid, sa.ForeignKey("users.id"), nullable=False),
        sa.Column("subject", sa.String(200), nullable=False),
        sa.Column("category", sa.String(20), nullable=False),
        sa.Column("product", sa.String(30), nullable=True),
        sa.Column("priority", sa.String(10), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("assignee_id", sa.Uuid, sa.ForeignKey("users.id"), nullable=True),
        sa.Column("row_version", sa.Integer, nullable=False, server_default="1"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("category IN ('license','installation','bug','question','other')", name="ck_ticket_category"),
        sa.CheckConstraint("priority IN ('low','normal','high','urgent')", name="ck_ticket_priority"),
        sa.CheckConstraint("status IN ('open','pending_customer','resolved','closed')", name="ck_ticket_status"),
    )
    op.create_index("ix_ticket_status_updated", "support_tickets", ["status", "updated_at"])
    op.create_index("ix_ticket_created_by", "support_tickets", ["created_by"])
    op.create_table(
        "ticket_messages",
        sa.Column("id", BIGINT, primary_key=True, autoincrement=True),
        sa.Column("ticket_id", BIGINT, sa.ForeignKey("support_tickets.id"), nullable=False),
        sa.Column("author_id", sa.Uuid, sa.ForeignKey("users.id"), nullable=False),
        sa.Column("body", sa.Text, nullable=False),
        sa.Column("internal", sa.Boolean, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_ticket_messages_ticket", "ticket_messages", ["ticket_id", "id"])


def downgrade() -> None:
    op.drop_index("ix_ticket_messages_ticket", table_name="ticket_messages")
    op.drop_table("ticket_messages")
    op.drop_index("ix_ticket_created_by", table_name="support_tickets")
    op.drop_index("ix_ticket_status_updated", table_name="support_tickets")
    op.drop_table("support_tickets")
