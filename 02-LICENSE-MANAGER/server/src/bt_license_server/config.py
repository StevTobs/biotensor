"""Configuration from environment variables (DEVELOPMENT_STANDARD §4: 12-factor, fail fast)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

ENVIRONMENTS = ("local", "test", "staging", "production")


class ConfigError(RuntimeError):
    """Raised at startup when configuration is missing or unsafe."""


def _bool(value: str | None, default: bool) -> bool:
    if value is None or value == "":
        return default
    return value.strip().lower() in ("1", "true", "yes", "on")


@dataclass(frozen=True)
class Settings:
    env: str
    database_url: str
    keys_dir: Path
    public_base_url: str = "http://127.0.0.1:8080"   # website origin: links in emails point to its /account/ pages
    api_base_url: str = ""                           # where browsers reach this API (default public_base_url)
    cookie_path: str = "/"                           # browser-side path of the API, e.g. /api/license behind the gateway
    releases_file: Path | None = None                # published installers (default: catalog/releases.v1.json)
    admin_static_dir: Path | None = None
    design_system_dir: Path | None = None
    download_base_url: str = ""                      # unused since 0.6.0 (public file host); kept so old configs load
    download_internal_path: str = ""                 # gateway `internal` location (X-Accel-Redirect)
    download_files_dir: Path | None = None           # same folder, read-only: hide releases whose file is missing
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = field(default="", repr=False)
    smtp_from: str = "no-reply@biotensor.invalid"
    trusted_proxy_count: int = 0
    rate_limits_enabled: bool = True
    register_require_phone: bool = False             # turn on once the website form sends phone (deploy order)
    cookie_secure: bool = True

    @property
    def is_production(self) -> bool:
        return self.env == "production"

    @property
    def api_url(self) -> str:
        return self.api_base_url or self.public_base_url

    def validate(self) -> None:
        if self.env not in ENVIRONMENTS:
            raise ConfigError(f"BT_LICENSE_ENV must be one of {ENVIRONMENTS}, got {self.env!r}")
        if not self.database_url:
            raise ConfigError("BT_LICENSE_DATABASE_URL is required")
        if self.env in ("staging", "production"):
            if self.database_url.startswith("sqlite"):
                raise ConfigError("SQLite is for local development and tests only; use PostgreSQL")
            if not self.smtp_host:
                raise ConfigError("BT_LICENSE_SMTP_HOST is required outside local/test (the dev outbox stores tokens)")
            if not self.cookie_secure:
                raise ConfigError("BT_LICENSE_COOKIE_SECURE must be true outside local/test")
            if not self.rate_limits_enabled:
                raise ConfigError("Rate limits cannot be disabled outside local/test")
            for name, url in (("BT_LICENSE_PUBLIC_BASE_URL", self.public_base_url), ("BT_LICENSE_API_BASE_URL", self.api_url)):
                if not url.startswith("https://"):
                    raise ConfigError(f"{name} must be https:// outside local/test (links carry one-time tokens)")
        if not self.cookie_path.startswith("/"):
            raise ConfigError("BT_LICENSE_COOKIE_PATH must start with /")


def _repo_path(*parts: str) -> Path | None:
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent.joinpath(*parts)
        if candidate.exists():
            return candidate
    return None


def load_settings(environ: dict[str, str] | None = None) -> Settings:
    env = os.environ if environ is None else environ
    admin_dir = env.get("BT_LICENSE_ADMIN_STATIC_DIR")
    ds_dir = env.get("BT_LICENSE_DESIGN_SYSTEM_DIR")
    settings = Settings(
        env=env.get("BT_LICENSE_ENV", "local"),
        database_url=env.get("BT_LICENSE_DATABASE_URL", ""),
        keys_dir=Path(env.get("BT_LICENSE_KEYS_DIR", "var/keys")),
        public_base_url=env.get("BT_LICENSE_PUBLIC_BASE_URL", "http://127.0.0.1:8080").rstrip("/"),
        api_base_url=env.get("BT_LICENSE_API_BASE_URL", "").rstrip("/"),
        cookie_path=env.get("BT_LICENSE_COOKIE_PATH", "/") or "/",
        releases_file=Path(env["BT_LICENSE_RELEASES_FILE"]) if env.get("BT_LICENSE_RELEASES_FILE") else None,
        admin_static_dir=Path(admin_dir) if admin_dir else _repo_path("02-LICENSE-MANAGER", "admin-dashboard"),
        design_system_dir=Path(ds_dir) if ds_dir else _repo_path("07-SHARED", "design-system"),
        download_internal_path=env.get("BT_LICENSE_DOWNLOAD_INTERNAL_PATH", "").rstrip("/"),
        download_files_dir=Path(env["BT_LICENSE_DOWNLOAD_FILES_DIR"]) if env.get("BT_LICENSE_DOWNLOAD_FILES_DIR") else None,
        smtp_host=env.get("BT_LICENSE_SMTP_HOST", ""),
        smtp_port=int(env.get("BT_LICENSE_SMTP_PORT", "587")),
        smtp_user=env.get("BT_LICENSE_SMTP_USER", ""),
        smtp_password=env.get("BT_LICENSE_SMTP_PASSWORD", ""),
        smtp_from=env.get("BT_LICENSE_SMTP_FROM", "no-reply@biotensor.invalid"),
        trusted_proxy_count=int(env.get("BT_LICENSE_TRUSTED_PROXY_COUNT", "0")),
        rate_limits_enabled=_bool(env.get("BT_LICENSE_RATE_LIMITS"), True),
        register_require_phone=_bool(env.get("BT_LICENSE_REGISTER_REQUIRE_PHONE"), False),
        cookie_secure=_bool(env.get("BT_LICENSE_COOKIE_SECURE"), env.get("BT_LICENSE_ENV", "local") not in ("local", "test")),
    )
    settings.validate()
    return settings
