"""Secure by default: unsafe settings are refused outside local/test (BT-03.01.34)."""
from __future__ import annotations

import pytest

from bt_license_server.config import ConfigError, load_settings

PG = "postgresql+psycopg://u@db/x"
SAFE = {"BT_LICENSE_ENV": "staging", "BT_LICENSE_DATABASE_URL": PG, "BT_LICENSE_SMTP_HOST": "smtp.example.invalid"}


def test_staging_with_safe_settings_loads():
    s = load_settings(SAFE)
    assert s.cookie_secure is True and s.rate_limits_enabled is True


@pytest.mark.parametrize("override", [
    {"BT_LICENSE_DATABASE_URL": "sqlite:///x.db"},
    {"BT_LICENSE_SMTP_HOST": ""},
    {"BT_LICENSE_COOKIE_SECURE": "false"},
    {"BT_LICENSE_RATE_LIMITS": "false"},
    {"BT_LICENSE_ENV": "prod"},
    {"BT_LICENSE_DATABASE_URL": ""},
])
def test_unsafe_settings_are_refused(override):
    with pytest.raises(ConfigError):
        load_settings({**SAFE, **override})


def test_smtp_password_not_in_repr():
    s = load_settings({**SAFE, "BT_LICENSE_SMTP_PASSWORD": "hunter2-secret"})
    assert "hunter2-secret" not in repr(s)
