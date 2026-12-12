"""Application context shared by services: settings, database, clock, keys, mail."""
from __future__ import annotations

import logging
import smtplib
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage

from sqlalchemy.orm import Session

from .catalog import Catalog, load_catalog
from .config import Settings
from .db import Database
from .models import EmailOutbox
from .security import DataCipher
from .signing import KeyRing

log = logging.getLogger("bt_license.context")


class Clock:
    """Injectable clock. `offset` may only be changed in tests (time travel for expiry scenarios)."""

    def __init__(self) -> None:
        self.offset = timedelta(0)

    def now(self) -> datetime:
        return datetime.now(UTC) + self.offset


def iso(dt: datetime | None) -> str | None:
    """Timestamp format used in signed documents: second precision, UTC, 'Z'."""
    if dt is None:
        return None
    return dt.astimezone(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def trunc(dt: datetime) -> datetime:
    return dt.astimezone(UTC).replace(microsecond=0)


class Mailer:
    def __init__(self, settings: Settings):
        self.settings = settings

    def send(self, session: Session, to_addr: str, subject: str, body: str) -> None:
        if not self.settings.smtp_host:
            # local / test: store in the outbox table (config.validate forbids this in staging / production)
            session.add(EmailOutbox(to_addr=to_addr, subject=subject, body=body))
            return
        msg = EmailMessage()
        msg["From"], msg["To"], msg["Subject"] = self.settings.smtp_from, to_addr, subject
        msg.set_content(body)
        with smtplib.SMTP(self.settings.smtp_host, self.settings.smtp_port, timeout=15) as smtp:
            smtp.starttls()
            if self.settings.smtp_user:
                smtp.login(self.settings.smtp_user, self.settings.smtp_password)
            smtp.send_message(msg)
        log.info("email sent", extra={"event": "email.sent", "subject": subject})


@dataclass
class AppContext:
    settings: Settings
    db: Database
    catalog: Catalog = field(default_factory=load_catalog)
    clock: Clock = field(default_factory=Clock)
    keyring: KeyRing = field(init=False)
    mailer: Mailer = field(init=False)
    _cipher: DataCipher | None = field(default=None, init=False)

    def __post_init__(self) -> None:
        self.keyring = KeyRing(self.settings.keys_dir)
        self.mailer = Mailer(self.settings)

    @property
    def cipher(self) -> DataCipher:
        if self._cipher is None:
            self._cipher = DataCipher.from_keys_dir(self.settings.keys_dir)
        return self._cipher

    def now(self) -> datetime:
        return self.clock.now()
