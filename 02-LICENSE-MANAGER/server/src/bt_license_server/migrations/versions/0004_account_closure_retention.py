"""Account closure and data retention (Privacy Policy 6, Terms 8)

- users.closed_at / users.anonymized_at, status 'closed'
- audit_log stays append-only, except that the retention job may delete rows older than 365 days
  (PostgreSQL only: row trigger checks the age itself, so a bug or a stolen app password cannot erase recent rows)

Revision ID: 0004
Revises: 0003
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

AUDIT_MIN_AGE_DAYS = 365  # keep in step with policy.SECURITY_LOG_RETENTION (shorter needs a new migration)


def upgrade() -> None:
    with op.batch_alter_table("users") as batch_op:
        batch_op.add_column(sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True))
        batch_op.add_column(sa.Column("anonymized_at", sa.DateTime(timezone=True), nullable=True))
        batch_op.drop_constraint("ck_users_status", type_="check")
        batch_op.create_check_constraint("ck_users_status", "status IN ('active','locked','closed','deleted')")
    if op.get_bind().dialect.name == "postgresql":
        op.execute("DROP TRIGGER IF EXISTS audit_log_append_only ON audit_log")
        op.execute("""
            CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR TRUNCATE ON audit_log
            FOR EACH STATEMENT EXECUTE FUNCTION bt_audit_append_only();
        """)
        op.execute(f"""
            CREATE FUNCTION bt_audit_retention_delete() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF coalesce(current_setting('bt.audit_retention', true), '') = 'on'
                   AND OLD.at < now() - interval '{AUDIT_MIN_AGE_DAYS} days' THEN
                    RETURN OLD;
                END IF;
                RAISE EXCEPTION 'audit_log is append-only (retention may delete rows older than {AUDIT_MIN_AGE_DAYS} days)';
            END $$;
        """)
        op.execute("""
            CREATE TRIGGER audit_log_retention_delete BEFORE DELETE ON audit_log
            FOR EACH ROW EXECUTE FUNCTION bt_audit_retention_delete();
        """)


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.execute("DROP TRIGGER IF EXISTS audit_log_retention_delete ON audit_log")
        op.execute("DROP FUNCTION IF EXISTS bt_audit_retention_delete()")
        op.execute("DROP TRIGGER IF EXISTS audit_log_no_update ON audit_log")
        op.execute("""
            CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_log
            FOR EACH STATEMENT EXECUTE FUNCTION bt_audit_append_only();
        """)
    op.execute("UPDATE users SET status = 'deleted' WHERE status = 'closed'")
    with op.batch_alter_table("users") as batch_op:
        batch_op.drop_constraint("ck_users_status", type_="check")
        batch_op.create_check_constraint("ck_users_status", "status IN ('active','locked','deleted')")
        batch_op.drop_column("anonymized_at")
        batch_op.drop_column("closed_at")
