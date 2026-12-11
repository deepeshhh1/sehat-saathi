"""Vercel entry point for the synthetic Sehat Saathi demo."""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("SEHAT_SAATHI_DATABASE_URL", "sqlite:////tmp/sehat_saathi.db")
os.environ.setdefault("SEHAT_SAATHI_DEMO_MODE", "true")

from sqlalchemy import text  # noqa: E402
from sqlalchemy.exc import IntegrityError, SQLAlchemyError  # noqa: E402
from backend.app.database import engine  # noqa: E402
from backend.app.main import app  # noqa: E402,F401
from backend.seed import run as seed  # noqa: E402

# Same key as backend.app.main's schema bootstrap lock. Only the
# transaction-scoped variant is used: session-level advisory locks are
# unsafe behind Supabase's transaction pooler (pgbouncer), where a lock can
# be orphaned on a pooled server connection and hang cold starts.
_BOOTSTRAP_LOCK_KEY = 613500721


def _seeded(connection=None):
    try:
        if connection is not None:
            return connection.execute(
                text("SELECT 1 FROM users WHERE id = 'u-doctor'")
            ).scalar() is not None
        with engine.connect() as own:
            return own.execute(
                text("SELECT 1 FROM users WHERE id = 'u-doctor'")
            ).scalar() is not None
    except SQLAlchemyError:
        return False


def _run_seed():
    try:
        seed()
    except IntegrityError:
        # A concurrent instance is seeding; wait briefly for its commit
        # instead of failing startup on the insert race.
        for _ in range(20):
            if _seeded():
                return
            time.sleep(0.25)
        if not _seeded():
            raise


def _seed_once():
    if engine.dialect.name != "postgresql":
        seed()
        return
    if _seeded():
        return
    locked = False
    try:
        with engine.begin() as connection:
            connection.execute(text("SET LOCAL statement_timeout = '10s'"))
            connection.execute(text("SET LOCAL lock_timeout = '5s'"))
            for attempt in range(21):
                locked = bool(connection.execute(
                    text("SELECT pg_try_advisory_xact_lock(:key)"),
                    {"key": _BOOTSTRAP_LOCK_KEY},
                ).scalar())
                if locked:
                    break
                if attempt < 20:
                    connection.execute(text("SELECT pg_sleep(0.25)"))
            if locked and not _seeded(connection):
                # The open transaction holds the xact lock (pinning one
                # pooled server connection) while seed() writes through
                # its own session; other instances see try-lock fail and
                # wait on _seeded() below instead of racing inserts.
                _run_seed()
    except SQLAlchemyError:
        if _seeded():
            return
        raise
    if locked:
        return
    for _ in range(20):
        if _seeded():
            return
        time.sleep(0.25)
    if not _seeded():
        _run_seed()


_seed_once()
