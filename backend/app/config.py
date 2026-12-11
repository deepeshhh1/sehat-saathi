"""Local backend configuration. `.env` is intentionally adjacent to this backend package."""
from functools import lru_cache
from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[1]
DOTENV_PATH = BACKEND_DIR / ".env"

class Settings(BaseSettings):
    ai_provider: str = "local"
    gemini_api_key: str = ""
    gemini_model: str = "gemini-2.5-flash"
    ai_model: str = ""
    ai_timeout_seconds: int = 30
    model_config = SettingsConfigDict(env_file=DOTENV_PATH, env_file_encoding="utf-8", extra="ignore")

@lru_cache
def get_settings() -> Settings:
    return Settings()

def safe_config_status() -> dict:
    settings = get_settings()
    return {"provider":settings.ai_provider,"gemini_configured":bool(settings.gemini_api_key),"gemini_key_length":len(settings.gemini_api_key),"model":settings.gemini_model,"dotenv_path":str(DOTENV_PATH),"config_source":"backend/.env plus process environment overrides"}
