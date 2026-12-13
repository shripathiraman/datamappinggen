import uuid

from pydantic import Field

from src.auth.constants import Role
from src.schemas import CustomModel, Name


class LoginRequest(CustomModel):
    username: Name = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)  # never stripped


class Principal(CustomModel):
    """Who is calling. Authorisation code depends on this only, never on how they signed in."""

    id: uuid.UUID
    username: str
    display_name: str
    role: Role

    @property
    def can_write(self) -> bool:
        return self.role.can_write
