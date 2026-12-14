import uuid

from pydantic import Field

from src.audit import AuditInfo
from src.catalogue.schemas import OptionalText
from src.schemas import CustomModel, Name


class ProjectCreate(CustomModel):
    name: Name = Field(min_length=1, max_length=128)
    description: OptionalText = Field(default=None, max_length=4000)


class ProjectUpdate(CustomModel):
    name: Name | None = Field(default=None, min_length=1, max_length=128)
    description: OptionalText = Field(default=None, max_length=4000)


class ProjectOut(CustomModel):
    id: uuid.UUID
    name: str
    description: str | None
    flow_count: int
    audit: AuditInfo
