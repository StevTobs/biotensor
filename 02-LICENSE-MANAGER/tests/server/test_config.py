"""Secure by default: unsafe settings are refused outside local/test (BT-03.01.34)."""
from __future__ import annotations

import pytest

from bt_license_server.config import ConfigError, load_settings

PG = "postgresql+psycopg://u@db/x"
SAFE = {"BT_LICENSE_ENV": "staging", "BT_LICENSE_DATABASE_URL": PG, "BT_LICENSE_SMTP_HOST": "smtp.example.invalid",
        "BT_LICENSE_PUBLIC_BASE_URL": "https://www.example.invalid"}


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


@pytest.mark.parametrize("override", [
    {"BT_LICENSE_PUBLIC_BASE_URL": "http://www.example.invalid"},
    {"BT_LICENSE_API_BASE_URL": "http://www.example.invalid/api/license"},
    {"BT_LICENSE_COOKIE_PATH": "api/license"},
])
def test_links_must_be_https_outside_local(override):
    """BT-03.01.50: email and download links carry one-time tokens, so they must never be plain http."""
    with pytest.raises(ConfigError):
        load_settings({**SAFE, **override})


def test_gateway_settings_for_same_origin_deploy():
    s = load_settings({**SAFE, "BT_LICENSE_API_BASE_URL": "https://www.example.invalid/api/license/",
                       "BT_LICENSE_COOKIE_PATH": "/api/license", "BT_LICENSE_TRUSTED_PROXY_COUNT": "1"})
    assert s.api_url == "https://www.example.invalid/api/license" and s.cookie_path == "/api/license"
    assert load_settings(SAFE).api_url == "https://www.example.invalid"  # defaults to the public base URL
