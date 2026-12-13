"""Signing-key lifecycle: create the first key, rotate with endorsement (BT-03.01.30)."""
from __future__ import annotations

import os
import secrets
import stat

from cryptography.fernet import Fernet
from sqlalchemy import select
from sqlalchemy.orm import Session

from .context import AppContext, iso, trunc
from .models import SigningKey
from .signing import KeyPair, endorsement_message


def init_data_key(ctx: AppContext) -> bool:
    """Create keys_dir/data.key (encrypts TOTP secrets at rest). Never overwrites an existing key."""
    path = ctx.settings.keys_dir / "data.key"
    if path.exists():
        return False
    ctx.settings.keys_dir.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, stat.S_IRUSR | stat.S_IWUSR)
    with os.fdopen(fd, "wb") as fh:
        fh.write(Fernet.generate_key())
    return True


def _new_key_id(ctx: AppContext) -> str:
    return f"lease-{ctx.now():%Y%m%d}-{secrets.token_hex(3)}"


def active_key(session: Session) -> SigningKey | None:
    return session.execute(select(SigningKey).where(SigningKey.purpose == "lease",
                                                    SigningKey.status == "active")).scalar_one_or_none()


def init_lease_key(ctx: AppContext, session: Session) -> SigningKey | None:
    """First key of a fresh installation. Returns None if a key is already active."""
    if active_key(session) is not None:
        return None
    pair = ctx.keyring.generate(_new_key_id(ctx))
    row = SigningKey(key_id=pair.key_id, purpose="lease", public_key=pair.public_b64, status="active",
                     created_at=trunc(ctx.now()))
    session.add(row)
    session.flush()
    return row


def rotate_lease_key(ctx: AppContext, session: Session) -> tuple[SigningKey, SigningKey]:
    """New key signs new leases; the old key is kept as 'retiring' so leases it signed stay valid
    until they expire, and it endorses the new key so offline clients that pinned it can trust the new one."""
    old = active_key(session)
    if old is None:
        raise RuntimeError("no active lease key: run `keys init` first")
    old_pair: KeyPair = ctx.keyring.load(old.key_id)
    new_pair = ctx.keyring.generate(_new_key_id(ctx))
    created = trunc(ctx.now())
    old.status = "retiring"
    session.flush()  # free the "one active key" unique index before inserting the new key
    endorsement = old_pair.sign(endorsement_message(new_pair.key_id, "lease", new_pair.public_b64, iso(created)))
    new = SigningKey(key_id=new_pair.key_id, purpose="lease", public_key=new_pair.public_b64, status="active",
                     endorsed_by=old.key_id, endorsement=endorsement, created_at=created)
    session.add(new)
    session.flush()
    return old, new
