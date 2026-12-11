from pathlib import Path
import os
from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker
from sqlalchemy.pool import NullPool

ROOT = Path(__file__).resolve().parents[2]
DATABASE_URL = os.environ.get("SEHAT_SAATHI_DATABASE_URL") or f"sqlite:///{ROOT / 'backend' / 'sehat_saathi.db'}"
if DATABASE_URL.startswith(("postgres://", "postgresql://")):
    DATABASE_URL = "postgresql+psycopg://" + DATABASE_URL.split("://", 1)[1]
if DATABASE_URL.startswith("sqlite:"):
    engine = create_engine(DATABASE_URL, pool_pre_ping=True,
                           connect_args={"check_same_thread": False})
else:
    # Production runs behind Supabase's transaction pooler (pgbouncer), which
    # cannot support psycopg prepared statements across pooled connections
    # (DuplicatePreparedStatement). Disable them. NullPool is deliberate:
    # idle SQLAlchemy-pooled connections held by many warm serverless
    # instances starve the pooler's small server-connection budget and
    # requests then hang on checkout.
    engine = create_engine(DATABASE_URL, poolclass=NullPool,
                           connect_args={"prepare_threshold": None, "connect_timeout": 5})
SessionLocal = sessionmaker(bind=engine, autocommit=False, autoflush=False)

class Base(DeclarativeBase):
    pass

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
