"""Alembic environment. The database URL comes from BT_LICENSE_DATABASE_URL (never from a file in Git)."""
from __future__ import annotations

import os

from alembic import context

from bt_license_server import models  # noqa: F401 - registers tables on Base.metadata
from bt_license_server.db import Base, make_engine

config = context.config
url = config.attributes.get("database_url") or os.environ.get("BT_LICENSE_DATABASE_URL", "")
if not url:
    raise RuntimeError("BT_LICENSE_DATABASE_URL is not set")


def run_migrations_offline() -> None:
    context.configure(url=url, target_metadata=Base.metadata, literal_binds=True, render_as_batch=True)
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connection = config.attributes.get("connection")
    if connection is not None:
        context.configure(connection=connection, target_metadata=Base.metadata, render_as_batch=True)
        with context.begin_transaction():
            context.run_migrations()
        return
    engine = make_engine(url)
    try:
        with engine.connect() as conn:
            context.configure(connection=conn, target_metadata=Base.metadata, render_as_batch=True)
            with context.begin_transaction():
                context.run_migrations()
    finally:
        engine.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
