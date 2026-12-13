from pydantic_settings import BaseSettings, SettingsConfigDict


class AuthConfig(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    ADMIN_USERNAME: str = "admin"
    ADMIN_PASSWORD: str | None = None
    # Sliding idle timeout and hard cap for a session.
    SESSION_IDLE_HOURS: int = 12
    SESSION_MAX_DAYS: int = 7
    # Set true when the app is served over HTTPS (MVP2 shared server).
    COOKIE_SECURE: bool = False


auth_settings = AuthConfig()
