"""Vercel serverless entry point for the Sehat Saathi API.

Serves the FastAPI app from backend/app. Demo data lives in an
ephemeral SQLite file under /tmp and is reseeded on cold start.
Demo mode is on so web testers can use the labelled simulated
AASPAS check-in (no phone/beacon on the public website).
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("SEHAT_SAATHI_DATABASE_URL", "sqlite:////tmp/sehat_saathi.db")
os.environ.setdefault("SEHAT_SAATHI_DEMO_MODE", "true")

from backend.app.main import app  # noqa: E402
from backend.app.database import SessionLocal  # noqa: E402
from backend.app import models  # noqa: E402

# Seed synthetic demo data on cold start if the demo accounts are missing
# (serverless /tmp is ephemeral, so this runs once per instance).
# Check for the demo doctor specifically: a partially-seeded DB must
# still get its demo logins (seed is idempotent upserts).
try:
    _db = SessionLocal()
    _doctor = _db.query(models.User).filter_by(email="doctor@sehatsaathi.demo").first()
    _db.close()
    if _doctor is None:
        from backend.seed import run as _seed
        _seed()
except Exception as _e:  # never block app startup on seeding
    print("seed-on-cold-start skipped:", _e)
