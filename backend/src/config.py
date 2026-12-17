"""App-wide settings. Domain-specific settings live in each package's config.py."""

from enum import StrEnum

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import URL, make_url


class Environment(StrEnum):
    LOCAL = "local"
    TEST = "test"
    PRODUCTION = "production"

    @property
    def show_docs(self) -> bool:
        return self in (Environment.LOCAL, Environment.TEST)


class Config(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # Either a full DATABASE_URL, or the parts below (docker-compose uses the parts so that
    # passwords with @, /, # or : work without URL-encoding).
    DATABASE_URL: str | None = None
    DB_HOST: str = "localhost"
    DB_PORT: int = 5432
    DB_NAME: str = "dmg"
    DB_USER: str = "dmg"
    DB_PASSWORD: str | None = None
    ENVIRONMENT: Environment = Environment.PRODUCTION
    APP_VERSION: str = "0.1.0"
    DMG_ENABLE_SAMPLE_DATA: bool = True

    @model_validator(mode="after")
    def _need_db(self) -> "Config":
        if not self.DATABASE_URL and self.DB_PASSWORD is None:
            raise ValueError("Set DATABASE_URL, or DB_HOST/DB_NAME/DB_USER/DB_PASSWORD")
        return self

    def database_url(self, driver: str = "asyncpg") -> URL:
        if self.DATABASE_URL:
            url = self.DATABASE_URL.replace("postgresql://", f"postgresql+{driver}://", 1)
            return make_url(url)
        return URL.create(
            f"postgresql+{driver}",
            username=self.DB_USER,
            password=self.DB_PASSWORD,
            host=self.DB_HOST,
            port=self.DB_PORT,
            database=self.DB_NAME,
        )


settings = Config()  # type: ignore[call-arg]
