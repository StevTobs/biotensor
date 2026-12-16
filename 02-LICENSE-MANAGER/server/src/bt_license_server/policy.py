"""Licence policy values (BT-03.01.15–26).

Approved values are constants. Values that wait for an owner decision (docs/DECISION_REQUIRED.md)
use the option proposed in FEATURE_MATRIX §4 and are marked; changing one is a one-line change here.
"""
from __future__ import annotations

from datetime import timedelta

# Approved (Checklist BT-03.01.15–22 ticked, FEATURE_MATRIX ✅)
TRIAL_DAYS = 7                                # Lite free trial (owner 2026-12-13; was 90). Source of truth: catalog trial_days
TRIAL_MAX_DAYS = 365                          # guard against typos when bt_admin sets a longer trial (proposed)
TRIAL_SOFT_MAX_DAYS = 30                      # owner 2026-12-14: should not exceed 30 days; longer needs a reason
LEASE_REFRESH = timedelta(days=30)            # BT-03.01.18 monthly validation
ANNUAL_TERM = timedelta(days=365)             # BT-03.01.21 annual licence
FIXED_TERM_MAX = timedelta(days=365)          # Education (owner 2026-12-16): staff set the end date, at most 1 year

# Proposed, waiting for decision
OFFLINE_GRACE = timedelta(days=14)            # D-04 → BT-03.01.23
TRIAL_STARTS_ON_FIRST_ACTIVATION = True       # D-02 (option ก)
TRANSFERS_PER_YEAR = 3                        # D-05 → BT-03.01.24 (self-service deactivations; admin resets not counted)
HARDWARE_MATCH_MIN = 2                        # BT-03.01.24: component hashes that must still match to keep a device
EXPIRED_MODE = "read_only"                    # D-03 → BT-03.01.25/26: open projects and earlier exports, no new train/export

# Security parameters
CLOCK_TOLERANCE = timedelta(hours=24)         # BT-03.01.31
DEVICE_REQUEST_MAX_SKEW = timedelta(minutes=5)
ACCESS_TOKEN_TTL = timedelta(minutes=15)
REFRESH_TOKEN_TTL = timedelta(days=30)
ADMIN_SESSION_TTL = timedelta(hours=8)
ADMIN_SESSION_IDLE = timedelta(hours=1)
WEB_SESSION_TTL = timedelta(days=7)           # website HttpOnly cookie session (BT-03.01.50), proposed W-1
WEB_SESSION_IDLE = timedelta(hours=24)
VERIFY_EMAIL_TTL = timedelta(hours=24)
RESET_PASSWORD_TTL = timedelta(minutes=30)
DOWNLOAD_TOKEN_TTL = timedelta(minutes=10)
LOGIN_LOCK_AFTER = 10                         # failed logins before a temporary lock
LOGIN_LOCK_FOR = timedelta(minutes=15)
PASSWORD_MIN_LENGTH = 10
IDEMPOTENCY_TTL = timedelta(hours=24)

# Data retention (Privacy Policy section 6, BT-02.01.16). "Proposed, pending review" on the website: the owner
# confirms the numbers. CLOSED_ACCOUNT_RETENTION: closed account -> anonymised. SECURITY_LOG_RETENTION: audit_log
# rows (they hold IP addresses) are deleted after this; the PostgreSQL guard in migration 0004 refuses younger rows.
CLOSED_ACCOUNT_RETENTION = timedelta(days=90)
SECURITY_LOG_RETENTION = timedelta(days=365)
STALE_ROW_RETENTION = timedelta(days=30)      # expired sessions / one-time links / download links kept this long

# Rate limits: (max requests, window). AUTH_ARCHITECTURE §4.
RATE_LIMITS: dict[str, tuple[int, timedelta]] = {
    "register_ip": (10, timedelta(hours=1)),
    "register_email": (5, timedelta(hours=1)),  # BT-03.01.01: caps verification mails to one address, new or existing
    "login_account": (5, timedelta(minutes=15)),
    "login_ip": (20, timedelta(minutes=1)),
    "verify_ip": (30, timedelta(hours=1)),
    "activate_license": (10, timedelta(hours=1)),
    "refresh_activation": (30, timedelta(hours=1)),
    "download_user": (20, timedelta(hours=1)),
    "admin_login_ip": (10, timedelta(minutes=15)),
    "admin_user_email": (5, timedelta(hours=1)),  # BT-06.01.03: staff-sent verification / reset mails per person
    "update_check_ip": (600, timedelta(hours=1)),  # BT-06.01.08: many machines of one site share an IP (NAT)
    "ticket_write_user": (20, timedelta(hours=1)),  # BT-06.01.09: new tickets + replies per customer account
    "telemetry_ip": (120, timedelta(hours=1)),  # BT-06.01.14: a batch per app every few minutes, many behind one NAT
}
