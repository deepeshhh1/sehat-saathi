"""Vercel entry point for the synthetic Sehat Saathi demo."""
import os
import sys
from contextlib import contextmanager

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("SEHAT_SAATHI_DATABASE_URL", "sqlite:////tmp/sehat_saathi.db")
os.environ.setdefault("SEHAT_SAATHI_DEMO_MODE", "true")

from sqlalchemy import text  # noqa: E402
from backend.app.database import engine  # noqa: E402


@contextmanager
def bootstrap_lock():
    if engine.dialect.name != "postgresql":
        yield
        return
    # Serialize initial seeding across cold starts. The open transaction pins
    # one pooled server connection for the whole lock window — required with
    # transaction pooling, where a bare session lock could be orphaned when
    # the server connection returns to the pool between statements. The key
    # matches backend.app.main's schema bootstrap lock.
    connection = engine.connect()
    transaction = connection.begin()
    connection.execute(text("SELECT pg_advisory_lock(613500721)"))
    try:
        yield
    finally:
        connection.execute(text("SELECT pg_advisory_unlock(613500721)"))
        transaction.commit()
        connection.close()


from backend.app.main import app  # noqa: E402,F401
from backend.seed import run as seed  # noqa: E402

with bootstrap_lock():
    seed()
