import uuid

from pydantic import Field

from src.auth.constants import MIN_PASSWORD_LENGTH, Role
from src.schemas import CustomModel, Name


class LoginRequest(CustomModel):
    username: Name = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)  # never stripped


class PasswordChange(CustomModel):
    current_password: str = Field(min_length=1, max_length=256)  # never stripped
    new_password: str = Field(min_length=MIN_PASSWORD_LENGTH, max_length=256)


class Principal(CustomModel):
    """Who is calling. Authorisation code depends on this only, never on how they signed in."""

    id: uuid.UUID
    username: str
    display_name: str
    role: Role
    must_change_password: bool = False
    all_projects: bool = False  # US-903: sees every project without being a member

    @property
    def can_write(self) -> bool:
        return self.role.can_write
