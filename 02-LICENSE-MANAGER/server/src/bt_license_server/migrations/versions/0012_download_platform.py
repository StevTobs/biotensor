"""download_tokens.platform — which installer of a release a download link is for (BT-03.01.51, Mac dmg).

One nullable column: links made before this revision keep NULL and are served the default (Windows) file.

Revision ID: 0012
Revises: 0011
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("download_tokens", sa.Column("platform", sa.String(32), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("download_tokens") as batch:
        batch.drop_column("platform")
