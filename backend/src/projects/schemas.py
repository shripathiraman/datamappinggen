import uuid
from typing import Literal

from pydantic import Field

from src.audit import AuditInfo
from src.catalogue.schemas import OptionalText
from src.projects.constants import FlowStatus, NodeType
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


# --- Flows (US-302) -------------------------------------------------------------------------

ScenarioNumber = Literal[1, 2, 3, 4, 5]


class FlowTemplateOut(CustomModel):
    """A scenario template: the node chain a new flow starts with."""

    scenario: int
    name: str
    node_types: list[NodeType]


class FlowCreate(CustomModel):
    name: Name = Field(min_length=1, max_length=128)
    description: OptionalText = Field(default=None, max_length=4000)
    scenario: ScenarioNumber | None = Field(
        default=None, description="Scenario template 1-5; null starts a blank flow with no nodes"
    )


class FlowUpdate(CustomModel):
    name: Name | None = Field(default=None, min_length=1, max_length=128)
    description: OptionalText = Field(default=None, max_length=4000)
    status: FlowStatus | None = None


class NodeOut(CustomModel):
    id: uuid.UUID
    position: int
    node_type: NodeType
    dataset_id: uuid.UUID | None
    label: str | None


class FlowSummary(CustomModel):
    id: uuid.UUID
    project_id: uuid.UUID
    name: str
    scenario: int | None
    description: str | None
    status: FlowStatus
    node_count: int
    audit: AuditInfo


class FlowOut(FlowSummary):
    project_name: str
    nodes: list[NodeOut]
