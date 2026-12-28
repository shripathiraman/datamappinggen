import uuid
from datetime import datetime
from typing import Literal, Self

from pydantic import Field, model_validator

from src.access.models import ProjectRole
from src.audit import AuditInfo
from src.catalogue.schemas import OptionalText
from src.mappings.constants import MAX_ROWS_PER_SAVE
from src.projects.constants import (
    MAX_HOP_NOTE_LENGTH,
    SCENARIO_TEMPLATES,
    FlowStatus,
    NodeType,
)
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
    can_edit: bool  # US-903: its flows, rules and systems
    can_manage: bool  # the project itself and its members
    my_role: ProjectRole | None  # none: seen as an admin or through access to all projects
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
    dataset_ids: list[uuid.UUID | None] = Field(
        default_factory=list,
        description="The dataset of each node of the template, in order; null links none. "
        "Left out: no node has a dataset yet.",
    )

    @model_validator(mode="after")
    def _one_dataset_per_node(self) -> Self:
        nodes = len(SCENARIO_TEMPLATES[self.scenario][1]) if self.scenario else 0
        if self.dataset_ids and len(self.dataset_ids) != nodes:
            raise ValueError("Give one dataset, or null, for each node of the template.")
        return self


class FlowClone(CustomModel):
    """US-305: copy a flow with its nodes and mappings."""

    project_id: uuid.UUID | None = Field(
        default=None, description="Project to clone into; omitted = the source flow's project"
    )
    name: Name | None = Field(
        default=None,
        min_length=1,
        max_length=128,
        description="Name of the copy. Omitted: the source name if free in the target project, "
        "else '<name> (copy)', '<name> (copy 2)', ... A given name that is taken is refused (409).",
    )


class ConnectionMapping(CustomModel):
    source_field_id: uuid.UUID
    target_field_id: uuid.UUID


class ConnectionCreate(CustomModel):
    """US-2208: connect two datasets by a new flow."""

    source_dataset_id: uuid.UUID
    target_dataset_id: uuid.UUID
    name: OptionalText = Field(
        default=None,
        max_length=128,
        description="Name of the flow. Omitted: '<source> to <target>', numbered like a clone "
        "if that is taken. A given name that is taken is refused (409).",
    )
    label: OptionalText = Field(default=None, max_length=128, description="On the connection")
    mappings: list[ConnectionMapping] = Field(
        default_factory=list,
        max_length=MAX_ROWS_PER_SAVE,
        description="The direct mappings the user confirmed",
    )

    @model_validator(mode="after")
    def _two_datasets(self) -> Self:
        if self.source_dataset_id == self.target_dataset_id:
            raise ValueError("Choose two different datasets.")
        return self


class FlowUpdate(CustomModel):
    name: Name | None = Field(default=None, min_length=1, max_length=128)
    description: OptionalText = Field(default=None, max_length=4000)
    status: FlowStatus | None = None


class NodeDataset(CustomModel):
    """The catalogue dataset a node is linked to, with its system, for display."""

    id: uuid.UUID
    name: str
    kind: str
    system_id: uuid.UUID
    system_name: str


class NodeOut(CustomModel):
    id: uuid.UUID
    position: int
    node_type: NodeType
    dataset_id: uuid.UUID | None
    dataset: NodeDataset | None = None
    label: str | None


# --- Nodes (US-303) -------------------------------------------------------------------------


class NodeCreate(CustomModel):
    node_type: NodeType
    dataset_id: uuid.UUID | None = None
    label: OptionalText = Field(default=None, max_length=128)
    position: int | None = Field(
        default=None, ge=1, description="Where to insert (1..n+1); omitted adds it at the end"
    )
    receives_from: list[uuid.UUID] | None = Field(
        default=None,
        max_length=50,
        description="US-2005: nodes that send data to the new node. When given (an empty list "
        "too), the flow uses explicit connections: a linear flow keeps its hops as connections, "
        "the node is added at the end and connected from exactly these nodes. Can't be combined "
        "with position.",
    )


class NodeUpdate(CustomModel):
    node_type: NodeType | None = None
    dataset_id: uuid.UUID | None = Field(
        default=None, description="A dataset id links the node; an explicit null unlinks it"
    )
    label: OptionalText = Field(default=None, max_length=128)


class NodeOrder(CustomModel):
    node_ids: list[uuid.UUID] = Field(
        description="Every node of the flow, once each, in the new order"
    )


class EdgeCreate(CustomModel):
    """US-1601: directed edge connecting a source node to a target node."""

    source_node_id: uuid.UUID
    target_node_id: uuid.UUID
    edge_label: OptionalText = Field(default=None, max_length=128)
    condition_expr: OptionalText = Field(
        default=None,
        max_length=MAX_HOP_NOTE_LENGTH,
        description="The hop's filter (US-2203). Left out when replacing edges: the hop keeps it.",
    )


class HopNotesUpdate(CustomModel):
    """US-2203: change a hop's filter and join note. Left out: kept. Null or blank clears it."""

    filter: OptionalText = Field(
        default=None, max_length=MAX_HOP_NOTE_LENGTH, description="Which rows the hop moves"
    )
    join: OptionalText = Field(
        default=None, max_length=MAX_HOP_NOTE_LENGTH, description="How the hop's tables are joined"
    )


class EdgeUpdate(CustomModel):
    """US-2005: change a connection's branch label (null or blank clears it)."""

    edge_label: OptionalText = Field(default=None, max_length=128)


class EdgeList(CustomModel):
    """US-1601: full list of directed edges for a flow."""

    edges: list[EdgeCreate]


class EdgeOut(CustomModel):
    id: uuid.UUID
    source_node_id: uuid.UUID
    target_node_id: uuid.UUID
    edge_label: str | None = None
    condition_expr: str | None = None


class FlowSummary(CustomModel):
    id: uuid.UUID
    project_id: uuid.UUID
    name: str
    scenario: int | None
    description: str | None
    status: FlowStatus
    node_count: int
    audit: AuditInfo


class HopSummary(CustomModel):
    """US-304/403: completeness of one hop (node N → node N+1) for the flow diagram. Counts
    are over LEAF target fields; parent objects are never counted."""

    source_node_id: uuid.UUID
    target_node_id: uuid.UUID
    mapped: int = Field(description="Target fields of the hop that have a mapping")
    not_needed: int = Field(description='US-403: target fields marked "not needed"')
    total: int | None = Field(
        description="Fields of the target node's dataset; null while the target node has no dataset"
    )
    percent: int | None = Field(
        description="US-403: (mapped + not_needed) / total, a whole percent rounded down; "
        "null while total is null or 0"
    )
    unused_sources: int | None = Field(
        description="US-2204: leaf source fields no mapping of the hop reads; for information "
        "only. Null while the source node has no dataset"
    )
    filter: str | None = Field(default=None, description="US-2203: which rows the hop moves")
    join: str | None = Field(default=None, description="US-2203: how its tables are joined")


class FlowOut(FlowSummary):
    project_name: str
    can_edit: bool  # US-903
    my_role: ProjectRole | None  # in its project, as in ProjectOut
    nodes: list[NodeOut]
    branching: bool = Field(
        default=False,
        description="US-1601: true once the flow uses explicit edges; its hops are then exactly "
        "its edges (none when it has no edges), else they are adjacent nodes",
    )
    edges: list[EdgeOut] = Field(
        default_factory=list,
        description="Explicit directed edges for branching flows; empty for MVP1 linear flows",
    )
    hops: list[HopSummary] = Field(
        description="One per directed hop (explicit edges or linear chain)"
    )


# --- Workspace Command Center (E19 / US-1901) -----------------------------------------------


class SampleDataStatus(CustomModel):
    loaded: bool
    project_count: int
    blueharbor_loaded: bool
    self_sample_loaded: bool
    enabled: bool


class WorkspaceCounts(CustomModel):
    projects: int
    non_sample_projects: int
    flows: int
    flows_draft: int
    flows_done: int
    completeness_percent: int | None
    open_questions: int
    drift_fields: int


class WorkspaceRecentFlow(CustomModel):
    id: uuid.UUID
    name: str
    project_id: uuid.UUID
    project_name: str
    scenario: int | None
    status: FlowStatus
    updated_at: datetime
    mapped: int
    not_needed: int
    total: int
    completeness_percent: int | None
    open_questions: int


class WorkspaceAttentionFlow(CustomModel):
    flow_id: uuid.UUID
    flow_name: str
    project_id: uuid.UUID
    project_name: str
    count: int


class WorkspaceAttentionDataset(CustomModel):
    dataset_id: uuid.UUID
    dataset_name: str
    system_name: str
    count: int


class WorkspaceScenarioFlow(CustomModel):
    flow_id: uuid.UUID
    flow_name: str
    project_name: str


class WorkspaceSummary(CustomModel):
    counts: WorkspaceCounts
    recent_flows: list[WorkspaceRecentFlow]
    attention_open_questions: list[WorkspaceAttentionFlow]
    attention_drift_datasets: list[WorkspaceAttentionDataset]
    scenario_sample_flows: dict[int, WorkspaceScenarioFlow]
    sample_data: SampleDataStatus | None = None
