"""Website cookie sessions: allow auth_sessions.kind = 'web' (BT-03.01.50)

Revision ID: 0003
Revises: 0002
"""
from collections.abc import Sequence

from alembic import op

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("auth_sessions") as batch_op:
        batch_op.drop_constraint("ck_session_kind", type_="check")
        batch_op.create_check_constraint("ck_session_kind", "kind IN ('access','refresh','admin','web')")


def downgrade() -> None:
    op.execute("DELETE FROM auth_sessions WHERE kind = 'web'")  # website sign-ins end; users sign in again
    with op.batch_alter_table("auth_sessions") as batch_op:
        batch_op.drop_constraint("ck_session_kind", type_="check")
        batch_op.create_check_constraint("ck_session_kind", "kind IN ('access','refresh','admin')")
