"""App-wide settings. Domain-specific settings live in each package's config.py."""

from enum import StrEnum

from pydantic import PostgresDsn
from pydantic_settings import BaseSettings, SettingsConfigDict


class Environment(StrEnum):
    LOCAL = "local"
    TEST = "test"
    PRODUCTION = "production"

    @property
    def show_docs(self) -> bool:
        return self in (Environment.LOCAL, Environment.TEST)


class Config(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    DATABASE_URL: PostgresDsn
    ENVIRONMENT: Environment = Environment.PRODUCTION
    APP_VERSION: str = "0.1.0"


settings = Config()  # type: ignore[call-arg]
