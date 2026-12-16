"""organizations.notes, version, updated_at — customer management in the admin console (BT-06.01.01).

notes      internal note for the BIOTENSOR sales / support team (never shown to the customer), nullable.
version    optimistic-concurrency counter (only ever incremented by the server, starts at 1): PATCH /admin/customers/{id} must send the version it read, a stale
           one gets 409 instead of silently overwriting another staff member's change. Existing rows start at 1.
updated_at last change made through the admin console, NULL until the first edit.

Revision ID: 0008
Revises: 0007
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


COLUMNS = ("updated_at", "version", "notes")


def upgrade() -> None:
    # Plain ADD COLUMN on both databases. No batch / table rebuild: on SQLite a rebuild drops `organizations`,
    # which licences and memberships reference (fails with foreign keys on).
    op.add_column("organizations", sa.Column("notes", sa.Text, nullable=True))
    op.add_column("organizations", sa.Column("version", sa.Integer, nullable=False, server_default="1"))
    op.add_column("organizations", sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    if op.get_bind().dialect.name == "sqlite":  # native DROP COLUMN (SQLite 3.35+), again without a table rebuild
        for col in COLUMNS:
            op.execute(f"ALTER TABLE organizations DROP COLUMN {col}")
    else:
        for col in COLUMNS:
            op.drop_column("organizations", col)
