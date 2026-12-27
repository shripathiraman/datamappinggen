import uuid

from src.access.models import ProjectRole
from src.audit import AuditActor
from src.schemas import CustomModel


class MemberIn(CustomModel):
    role: ProjectRole


class PersonOut(AuditActor):
    read_only: bool  # a Viewer account, so only ever a Viewer of a project (BUG-232)


class MemberOut(CustomModel):
    user_id: uuid.UUID
    username: str
    display_name: str
    is_active: bool
    read_only: bool  # as in PersonOut
    role: ProjectRole
