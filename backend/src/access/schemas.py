import uuid

from src.access.models import ProjectRole
from src.schemas import CustomModel


class MemberIn(CustomModel):
    role: ProjectRole


class MemberOut(CustomModel):
    user_id: uuid.UUID
    username: str
    display_name: str
    is_active: bool
    role: ProjectRole
