"""Non-destructive one-time setup: preserve existing database and provider config."""
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
from datetime import datetime

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

root_env = ROOT / ".env"
if not root_env.exists():
    text = (ROOT / ".env.example").read_text().replace("GENERATE_DURING_SETUP", secrets.token_urlsafe(48))
    root_env.write_text(text, encoding="utf-8")

backend_env = ROOT / "backend/.env"
if not backend_env.exists():
    backend_env.write_text("AI_PROVIDER=local\nGEMINI_API_KEY=\nGEMINI_MODEL=gemini-2.5-flash\nAI_TIMEOUT_SECONDS=30\n", encoding="utf-8")

db = ROOT / "backend/sehat_saathi.db"
if db.exists():
    backups = ROOT / ".runtime/backups"
    backups.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(db) as src, sqlite3.connect(backups / ("setup-" + datetime.now().strftime("%Y%m%d-%H%M%S") + ".db")) as dst:
        src.backup(dst)
    print("[OK] Existing database backed up and preserved")
else:
    subprocess.run([sys.executable, str(ROOT / "backend/seed.py")], cwd=ROOT, check=True)

from aaspas.config import load_env
load_env(root_env)
from backend.app.main import app
print("[OK] Backend imports and additive schema migrations")
subprocess.run([sys.executable, str(ROOT / "tools/build_phone_bundle.py")], check=True)

