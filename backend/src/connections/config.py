from pydantic_settings import BaseSettings, SettingsConfigDict


class ConnectionsConfig(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    DMG_SECRET_KEY: str | None = None
