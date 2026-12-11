"""Shared, dependency-free configuration reader; process environment wins."""
import os
from pathlib import Path


def load_env(path):
    path = Path(path)
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip("\"'"))


def load_phone_config():
    folder = Path(__file__).resolve().parent
    root = folder.parent if folder.name == "aaspas" else folder
    config = os.environ.get("AASPAS_CONFIG")
    load_env(config or root / "aaspas.env")
    if not config:
        load_env(root / "phone" / "aaspas.env")

