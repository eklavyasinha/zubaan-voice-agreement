from __future__ import annotations

from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime configuration loaded from environment variables or optional .env."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.5-flash-lite"
    gemini_transcribe_model: str = "gemini-3.5-transcribe"
    zubaan_db_path: str = "./data/zubaan.db"
    zubaan_ttl_days: int = 7
    zubaan_join_rate_limit_per_minute: int = 5
    zubaan_static_dir: str = "./frontend/dist"
    zubaan_ai_timeout_seconds: float = 8.0
    zubaan_cleanup_interval_seconds: int = 3600


@lru_cache
def get_settings() -> Settings:
    return Settings()
