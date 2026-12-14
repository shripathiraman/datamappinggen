import uuid
from typing import Annotated

from pydantic import AfterValidator, Field

from src.audit import AuditInfo
from src.catalogue.constants import DatasetKind, SystemKind
from src.schemas import CustomModel, Name

# Blank optional text is stored as null, so "not set" has one representation.
OptionalText = Annotated[Name | None, AfterValidator(lambda v: v or None)]


class SystemCreate(CustomModel):
    name: Name = Field(min_length=1, max_length=128)
    kind: SystemKind
    owner: OptionalText = Field(default=None, max_length=128)
    description: OptionalText = Field(default=None, max_length=4000)


class SystemUpdate(CustomModel):
    name: Name | None = Field(default=None, min_length=1, max_length=128)
    kind: SystemKind | None = None
    owner: OptionalText = Field(default=None, max_length=128)
    description: OptionalText = Field(default=None, max_length=4000)


class SystemOut(CustomModel):
    id: uuid.UUID
    name: str
    kind: SystemKind
    owner: str | None
    description: str | None
    audit: AuditInfo


class DatasetCreate(CustomModel):
    name: Name = Field(min_length=1, max_length=128)
    kind: DatasetKind
    physical_name: OptionalText = Field(default=None, max_length=512)
    description: OptionalText = Field(default=None, max_length=4000)


class DatasetUpdate(CustomModel):
    name: Name | None = Field(default=None, min_length=1, max_length=128)
    kind: DatasetKind | None = None
    physical_name: OptionalText = Field(default=None, max_length=512)
    description: OptionalText = Field(default=None, max_length=4000)


class DatasetOut(CustomModel):
    id: uuid.UUID
    system_id: uuid.UUID
    name: str
    kind: DatasetKind
    physical_name: str | None
    description: str | None
    audit: AuditInfo


class FlowRef(CustomModel):
    """A flow that uses a catalogue entry. Filled in once flows and mappings exist (E3/E4)."""

    id: uuid.UUID
    name: str
    project_id: uuid.UUID
    project_name: str
