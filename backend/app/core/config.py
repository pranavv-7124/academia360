from functools import lru_cache
from pathlib import Path

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BASE_DIR / ".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "ACADEMIA 360"
    environment: str = "development"
    database_url: str = f"sqlite:///{(BASE_DIR / 'academia360.db').as_posix()}"
    storage_dir: Path = BASE_DIR / "storage"
    # Development convenience: create missing tables at startup. In production set it to false and run
    # `alembic upgrade head` instead, so schema changes are applied as reviewed migrations.
    auto_create_tables: bool = True
    secret_key: str = "change-me-in-production-use-a-long-random-string"
    access_token_minutes: int = 60 * 24 * 7
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    default_timezone: str = "Asia/Kolkata"
    max_upload_mb: int = 100
    # Keep a copy of every uploaded file in the database, and put files back from it if the disk was wiped.
    # For hosts with no lasting disk (free cloud containers); leave off on a normal server.
    mirror_files_to_db: bool = False
    ai_provider: str = "gemini"  # gemini | anthropic | local (only the trained local model)
    # The marking model trained in ml/ (VS Code task "Train marking model"). Used on its own when no AI key is set,
    # and as a second check next to Gemini or Claude when one is.
    local_model_dir: Path = BASE_DIR.parent / "ml" / "models" / "latest"
    local_model_enabled: bool = True
    gemini_api_key: str | None = None
    gemini_model: str = "gemini-2.5-flash"
    anthropic_api_key: str | None = None
    anthropic_model: str = "claude-sonnet-5-5"
    similarity_threshold: float = 0.45
    # First college admin, created at startup if missing
    institution_name: str = "Demo Institute of Technology"
    admin_email: str | None = None
    admin_password: str | None = None
    admin_name: str = "College Admin"

    @field_validator("database_url")
    @classmethod
    def _driver(cls, v: str) -> str:
        """Accept connection strings as hosts give them (postgres://, postgresql://) and use the installed psycopg 3 driver."""
        for prefix in ("postgres://", "postgresql://"):
            if v.startswith(prefix):
                return "postgresql+psycopg://" + v[len(prefix):]
        return v

    @property
    def cors_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    s = Settings()
    s.storage_dir.mkdir(parents=True, exist_ok=True)
    return s
