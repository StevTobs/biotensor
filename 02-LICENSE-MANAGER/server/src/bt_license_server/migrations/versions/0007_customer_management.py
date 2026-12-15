"""organizations.notes, version, updated_at — customer management in the admin console (BT-06.01.01).

notes      internal note for the BIOTENSOR sales / support team (never shown to the customer), nullable.
version    optimistic-concurrency counter: PATCH /admin/customers/{id} must send the version it read, a stale
           one gets 409 instead of silently overwriting another staff member's change. Existing rows start at 1.
updated_at last change made through the admin console, NULL until the first edit.

Revision ID: 0007
Revises: 0006
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("organizations") as b:
        b.add_column(sa.Column("notes", sa.Text, nullable=True))
        b.add_column(sa.Column("version", sa.Integer, nullable=False, server_default="1"))
        b.add_column(sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True))
        b.create_check_constraint("ck_organizations_version", "version >= 1")


def downgrade() -> None:
    with op.batch_alter_table("organizations") as b:
        b.drop_constraint("ck_organizations_version", type_="check")
        b.drop_column("updated_at")
        b.drop_column("version")
        b.drop_column("notes")
