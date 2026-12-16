"""Education edition with a fixed term (owner 2026-12-16).

licenses.edition gains 'education' and licenses.term gains 'fixed': staff choose the end date when they issue
the licence (at most policy.FIXED_TERM_MAX). A fixed-term licence always has an expiry date (ck_license_fixed).
Existing rows are not changed.

Revision ID: 0007
Revises: 0006
"""
from __future__ import annotations

from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("licenses") as b:
        b.drop_constraint("ck_license_edition", type_="check")
        b.create_check_constraint("ck_license_edition",
                                  "edition IN ('lite','professional','enterprise','education','runtime-pro')")
        b.drop_constraint("ck_license_term", type_="check")
        b.create_check_constraint("ck_license_term", "term IN ('trial','annual','lifetime','fixed')")
        b.create_check_constraint("ck_license_fixed", "term <> 'fixed' OR expires_at IS NOT NULL")


def downgrade() -> None:
    # Refuses (constraint violation) while Education licences exist: revoke and delete them by hand first, so a
    # downgrade never silently changes what a customer was given.
    with op.batch_alter_table("licenses") as b:
        b.drop_constraint("ck_license_fixed", type_="check")
        b.drop_constraint("ck_license_term", type_="check")
        b.create_check_constraint("ck_license_term", "term IN ('trial','annual','lifetime')")
        b.drop_constraint("ck_license_edition", type_="check")
        b.create_check_constraint("ck_license_edition",
                                  "edition IN ('lite','professional','enterprise','runtime-pro')")
