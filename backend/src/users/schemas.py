import re
import uuid

from pydantic import Field, field_validator

from src.access.models import ProjectRole
from src.audit import AuditInfo
from src.auth.constants import MIN_PASSWORD_LENGTH, Role
from src.schemas import CustomModel, Name

USERNAME_RE = re.compile(r"^[A-Za-z0-9._-]{2,64}$")
Password = Field(min_length=MIN_PASSWORD_LENGTH, max_length=256)


class UserCreate(CustomModel):
    username: Name = Field(min_length=2, max_length=64)
    display_name: Name = Field(min_length=1, max_length=128)
    password: str = Password
    role: Role
    all_projects: bool = False  # US-903

    @field_validator("username")
    @classmethod
    def _username(cls, v: str) -> str:
        if not USERNAME_RE.match(v):
            raise ValueError("Use 2-64 letters, digits, dots, dashes or underscores")
        return v


class UserUpdate(CustomModel):
    display_name: Name | None = Field(default=None, min_length=1, max_length=128)
    role: Role | None = None
    is_active: bool | None = None
    all_projects: bool | None = None


class PasswordReset(CustomModel):
    password: str = Password


class UserProject(CustomModel):
    """US-906: a project that the user is a member of."""

    id: uuid.UUID
    name: str
    role: ProjectRole


class UserOut(CustomModel):
    id: uuid.UUID
    username: str
    display_name: str
    role: Role
    is_active: bool
    all_projects: bool
    projects: list[UserProject]
    audit: AuditInfo
