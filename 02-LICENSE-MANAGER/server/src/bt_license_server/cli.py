"""Operator CLI: `bt-license-admin <command>`.

There is no default admin account or password. Staff accounts are created here with a password typed at
the prompt (or BT_LICENSE_NEW_STAFF_PASSWORD for automation) and a TOTP secret shown once.
"""
from __future__ import annotations

import argparse
import getpass
import json
import os
import sys
from datetime import UTC, datetime

from sqlalchemy import select

from . import keys, migrate
from .config import load_settings
from .context import AppContext, iso
from .db import Database
from .guards import audit, purge_expired
from .models import License, Membership, Organization, StaffRole, User
from .security import hash_password, new_totp_secret, totp_uri
from .services.accounts import check_password_policy, normalize_email
from .services.privacy import PrivacyError, close_account, export_user, run_retention

STAFF_ROLES = ("bt_admin", "bt_sales", "bt_support")


def _ctx() -> AppContext:
    settings = load_settings()
    return AppContext(settings=settings, db=Database(settings.database_url))


def cmd_migrate(_args: argparse.Namespace) -> int:
    settings = load_settings()
    migrate.upgrade(settings.database_url)
    print("database is at the latest schema")
    return 0


def cmd_keys_init(_args: argparse.Namespace) -> int:
    ctx = _ctx()
    print("data key:", "created" if keys.init_data_key(ctx) else "already present")
    with ctx.db.session() as s:
        row = keys.init_lease_key(ctx, s)
        if row is None:
            print("lease key: an active key already exists")
        else:
            audit(s, "key.create", "signing_key", row.key_id)
            print(f"lease key: created {row.key_id}")
            print(f"public key (pin this in client builds): {row.public_key}")
    return 0


def cmd_keys_rotate(_args: argparse.Namespace) -> int:
    ctx = _ctx()
    with ctx.db.session() as s:
        old, new = keys.rotate_lease_key(ctx, s)
        audit(s, "key.rotate", "signing_key", new.key_id, old_key=old.key_id)
        print(f"rotated: {old.key_id} -> retiring, {new.key_id} -> active (endorsed by {old.key_id})")
    return 0


def cmd_keys_list(_args: argparse.Namespace) -> int:
    ctx = _ctx()
    from .models import SigningKey

    with ctx.db.session() as s:
        for k in s.execute(select(SigningKey).order_by(SigningKey.created_at)).scalars():
            print(f"{k.key_id}\t{k.status}\t{iso(k.created_at)}\t{k.public_key}")
    return 0


def _read_password(confirm: bool = True) -> str:
    env = os.environ.get("BT_LICENSE_NEW_STAFF_PASSWORD")
    if env:
        return env
    pw = getpass.getpass("Password (min 10 chars): ")
    if confirm and getpass.getpass("Repeat password: ") != pw:
        raise SystemExit("passwords do not match")
    return pw


def cmd_create_staff(args: argparse.Namespace) -> int:
    ctx = _ctx()
    role = args.role
    if role not in STAFF_ROLES:
        raise SystemExit(f"role must be one of {STAFF_ROLES}")
    email = normalize_email(args.email)
    password = _read_password()
    check_password_policy(password)
    secret = new_totp_secret()
    with ctx.db.session() as s:
        if s.execute(select(User).where(User.email == email)).scalar_one_or_none():
            raise SystemExit("a user with this email already exists")
        user = User(email=email, password_hash=hash_password(password), name=args.name, accepted_terms_version="staff",
                    email_verified_at=datetime.now(UTC), mfa_secret_enc=ctx.cipher.encrypt(secret))
        s.add(user)
        s.flush()
        s.add(StaffRole(user_id=user.id, role=role))
        audit(s, "staff.create", "user", user.id, role=role)
    print(f"staff user {email} created with role {role}")
    print("Add this to an authenticator app now. It is shown only once:")
    print(totp_uri(secret, email))
    return 0


def cmd_purge(_args: argparse.Namespace) -> int:
    ctx = _ctx()
    with ctx.db.session() as s:
        print(json.dumps(purge_expired(ctx, s)))
    return 0


def _refused(e: PrivacyError) -> int:
    print(json.dumps({"refused": str(e), "blockers": e.blockers, "changed": False}, ensure_ascii=False, indent=2))
    return 2


def cmd_close_account(args: argparse.Namespace) -> int:
    """Terms 8: staff closes an account after confirming the request came from the account's own address."""
    ctx = _ctx()
    try:
        with ctx.db.session() as s:
            out = close_account(ctx, s, args.email, reason=args.reason, staff=args.staff, dry_run=args.dry_run)
    except PrivacyError as e:
        return _refused(e)
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


def cmd_retention(args: argparse.Namespace) -> int:
    """Privacy 6: anonymise accounts closed > 90 days, delete security log > 1 year, stale rows. Cron daily."""
    ctx = _ctx()
    with ctx.db.session() as s:
        report = run_retention(ctx, s, dry_run=args.dry_run).as_dict()
    if not args.dry_run:
        with ctx.db.session() as s:
            report["housekeeping"] = purge_expired(ctx, s)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


def cmd_export_user(args: argparse.Namespace) -> int:
    """Privacy 7: one person's data as JSON (no password hash, token or secret). Send it to the verified address."""
    ctx = _ctx()
    try:
        with ctx.db.session() as s:
            data = export_user(ctx, s, args.email)
    except PrivacyError as e:
        return _refused(e)
    text = json.dumps(data, ensure_ascii=False, indent=2, default=str)
    if args.output:
        fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)  # never overwrite, owner-only
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        print(f"written: {args.output}")
    else:
        print(text)
    return 0


def cmd_seed_demo(_args: argparse.Namespace) -> int:
    """Sample data for local demos and staging (never production). Every name says it is sample data (AGENTS.md)."""
    ctx = _ctx()
    if ctx.settings.env not in ("local", "test", "staging"):
        raise SystemExit("seed-demo is only allowed when BT_LICENSE_ENV is local, test or staging")
    password = _read_password()
    check_password_policy(password)
    with ctx.db.session() as s:
        created = []
        for i, (org_name, edition, term) in enumerate([
            ("ตัวอย่าง บริษัท เอ (Sample)", "professional", "annual"),
            ("ตัวอย่าง โรงงาน บี (Sample)", "enterprise", "lifetime"),
            ("Sample Runtime Customer", "runtime-pro", "annual"),
            ("Sample Expired Customer", "professional", "annual-expired"),  # for the "licence expired" page
        ], start=1):
            email = f"sample{i}@example.com"
            if s.execute(select(User).where(User.email == email)).scalar_one_or_none():
                continue
            user = User(email=email, password_hash=hash_password(password), name=f"Sample User {i}",
                        accepted_terms_version="sample", email_verified_at=datetime.now(UTC))
            org = Organization(name=org_name)
            s.add_all([user, org])
            s.flush()
            s.add(Membership(user_id=user.id, organization_id=org.id, role="org_owner"))
            product = "vision-runtime" if edition == "runtime-pro" else "vision-forge"
            start = datetime.now(UTC).replace(microsecond=0)
            if term == "annual-expired":
                term, start = "annual", start.replace(year=start.year - 2)  # ended a year ago
            s.add(License(organization_id=org.id, product=product, edition=edition, term=term, seats=2, status="active",
                          starts_at=start, expires_at=start.replace(year=start.year + 1) if term == "annual" else None,
                          catalog_version=ctx.catalog.version, custom_entitlements={},
                          order_reference=f"SAMPLE-{i:04d}"))
            created.append(email)
        audit(s, "demo.seed", "system", "seed-demo", users=created)
    print("sample users:", ", ".join(created) or "(already present)")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="bt-license-admin", description="BIOTENSOR License Server operator tool")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("migrate", help="apply database migrations").set_defaults(fn=cmd_migrate)
    k = sub.add_parser("keys", help="signing keys").add_subparsers(dest="keys_cmd", required=True)
    k.add_parser("init", help="create data key and first lease key").set_defaults(fn=cmd_keys_init)
    k.add_parser("rotate", help="rotate the lease signing key").set_defaults(fn=cmd_keys_rotate)
    k.add_parser("list", help="list signing keys").set_defaults(fn=cmd_keys_list)
    st = sub.add_parser("create-staff", help="create a BIOTENSOR staff account (MFA)")
    st.add_argument("--email", required=True)
    st.add_argument("--name", required=True)
    st.add_argument("--role", required=True, choices=STAFF_ROLES)
    st.set_defaults(fn=cmd_create_staff)
    sub.add_parser("purge", help="delete expired nonces, rate-limit buckets, idempotency records").set_defaults(fn=cmd_purge)
    sub.add_parser("seed-demo", help="load labelled sample data (local/test only)").set_defaults(fn=cmd_seed_demo)
    ca = sub.add_parser("close-account", help="close a customer account (Terms 8); data is anonymised later")
    ca.add_argument("--email", required=True)
    ca.add_argument("--reason", required=True, help="e.g. 'user request by email 2026-12-13' (no personal data)")
    ca.add_argument("--staff", help="who handled the request (staff email or name), stored in the audit log")
    ca.add_argument("--dry-run", action="store_true", help="show what would change, change nothing")
    ca.set_defaults(fn=cmd_close_account)
    rt = sub.add_parser("retention", help="apply data retention (Privacy 6); run daily from cron")
    rt.add_argument("--dry-run", action="store_true", help="count what would be removed, remove nothing")
    rt.set_defaults(fn=cmd_retention)
    ex = sub.add_parser("export-user", help="export one person's data as JSON (Privacy 7)")
    ex.add_argument("--email", required=True)
    ex.add_argument("--output", help="write to this new file (mode 600) instead of stdout")
    ex.set_defaults(fn=cmd_export_user)
    args = parser.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
