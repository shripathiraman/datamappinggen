"""Projects and flows (E3). A project groups the flows of one initiative (US-301).

Flows are created by US-302; the table exists now so a project can count and delete them.
Deleting a project deletes its flows (US-301 AC2, ON DELETE CASCADE). E4's mapping and E3's
node tables must hang off ``flow.id`` with ON DELETE CASCADE too, so the same delete removes
them, while catalogue rows stay (they are only referenced, never owned).
"""

import uuid

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    false,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from src.audit import AuditMixin
from src.database import Base
from src.projects.constants import SCENARIOS, FlowStatus, NodeType

_STATUSES = ", ".join(f"'{s.value}'" for s in FlowStatus)
_NODE_TYPES = ", ".join(f"'{t.value}'" for t in NodeType)
_SCENARIOS = ", ".join(str(s) for s in SCENARIOS)


class Project(AuditMixin, Base):
    __tablename__ = "project"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(128))
    description: Mapped[str | None] = mapped_column(Text)
    is_sample: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")

    __table_args__ = (
        # "Retail" and "retail" are one project, like system names.
        Index("project_name_lower_key", func.lower(name), unique=True),
    )


class Flow(AuditMixin, Base):
    __tablename__ = "flow"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("project.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(128))
    # 1-5 = the PRD scenario templates; null = custom or blank.
    scenario: Mapped[int | None] = mapped_column(SmallInteger)
    description: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(
        String(16), default=FlowStatus.DRAFT.value, server_default=FlowStatus.DRAFT.value
    )
    # US-1601: False = MVP1 linear flow (hops are adjacent positions); True = branching flow
    # (hops are exactly its FlowEdge rows, possibly none). Set by the first edge write.
    branching: Mapped[bool] = mapped_column(Boolean, default=False, server_default=false())

    __table_args__ = (
        Index("flow_project_name_lower_key", project_id, func.lower(name), unique=True),
        Index(
            "flow_name_trgm_idx",
            "name",
            postgresql_using="gin",
            postgresql_ops={"name": "gin_trgm_ops"},
        ),
        Index(
            "flow_description_trgm_idx",
            "description",
            postgresql_using="gin",
            postgresql_ops={"description": "gin_trgm_ops"},
        ),
        CheckConstraint(f"status IN ({_STATUSES})", name="status"),
        CheckConstraint(f"scenario IS NULL OR scenario IN ({_SCENARIOS})", name="scenario"),
    )


class FlowNode(AuditMixin, Base):
    """One step of a flow (US-302 creates them from a template, US-303 edits them).

    ``position`` runs 1..n inside a flow. The unique key is deferred so US-303 can renumber
    nodes in one transaction. ``dataset_id`` is empty until someone links the node to a catalogue
    dataset; the catalogue row is only referenced, so deleting a flow never deletes it.
    """

    __tablename__ = "flow_node"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    flow_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("flow.id", ondelete="CASCADE"))
    position: Mapped[int] = mapped_column(SmallInteger)
    node_type: Mapped[str] = mapped_column(String(8))
    dataset_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("dataset.id", ondelete="RESTRICT"), index=True
    )
    label: Mapped[str | None] = mapped_column(String(128))

    __table_args__ = (
        UniqueConstraint(
            "flow_id",
            "position",
            name="flow_node_position_key",
            deferrable=True,
            initially="DEFERRED",
        ),
        CheckConstraint("position >= 1", name="position"),
        CheckConstraint(f"node_type IN ({_NODE_TYPES})", name="node_type"),
    )


class FlowEdge(AuditMixin, Base):
    """US-1601: directed edge between two nodes of a flow (N:1, 1:N, DAG topologies).

    MVP1 linear flows have zero rows here and use implicit ``position`` adjacency.
    Once a flow has explicit edges, hops are defined by these rows instead.
    """

    __tablename__ = "flow_edge"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    flow_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("flow.id", ondelete="CASCADE"))
    source_node_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("flow_node.id", ondelete="CASCADE")
    )
    target_node_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("flow_node.id", ondelete="CASCADE")
    )
    edge_label: Mapped[str | None] = mapped_column(String(128))

    __table_args__ = (
        UniqueConstraint("flow_id", "source_node_id", "target_node_id", name="flow_edge_pair_key"),
        Index("flow_edge_flow_id_idx", flow_id),
        CheckConstraint("source_node_id <> target_node_id", name="flow_edge_distinct_nodes"),
    )


class HopNote(AuditMixin, Base):
    """US-2203: which rows a hop moves (``filter_text``) and how its tables are joined
    (``join_text``). Keyed by the hop's node pair, like mappings, so linear and branching flows
    store it the same way; a branching connection's condition is this filter."""

    __tablename__ = "flow_hop_note"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    flow_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("flow.id", ondelete="CASCADE"))
    source_node_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("flow_node.id", ondelete="CASCADE")
    )
    target_node_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("flow_node.id", ondelete="CASCADE")
    )
    filter_text: Mapped[str | None] = mapped_column(Text)
    join_text: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        UniqueConstraint("source_node_id", "target_node_id", name="flow_hop_note_pair_key"),
        Index("flow_hop_note_flow_id_idx", flow_id),
        Index("flow_hop_note_target_node_id_idx", target_node_id),
    )
