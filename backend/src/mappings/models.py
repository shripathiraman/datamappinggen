"""Field mappings (E4): one row per target field of a hop, with its ordered source fields.

A hop is a pair of ADJACENT nodes of one flow (PRD: Flow → Nodes → Fields → Mappings between
adjacent nodes). The database can't check adjacency, so the service does, under the flow lock
that node changes take too (US-303), and node changes that end an adjacency delete the hop's
mappings (``projects.nodes``).

* ``flow_id``, ``source_node_id`` and ``target_node_id`` CASCADE: deleting a flow, a project
  or a node deletes its mappings.
* Catalogue fields are only referenced (RESTRICT): a mapped field can't be deleted (FR-7).
"""

import uuid

from sqlalchemy import CheckConstraint, ForeignKey, Index, SmallInteger, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from src.audit import AuditMixin
from src.database import Base
from src.mappings.constants import TransformType

_TYPES = ", ".join(f"'{t.value}'" for t in TransformType)


class Mapping(AuditMixin, Base):
    __tablename__ = "mapping"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    flow_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("flow.id", ondelete="CASCADE"))
    source_node_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("flow_node.id", ondelete="CASCADE")
    )
    target_node_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("flow_node.id", ondelete="CASCADE")
    )
    target_field_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("field.id", ondelete="RESTRICT"))
    transform_type: Mapped[str] = mapped_column(
        String(16), default=TransformType.DIRECT.value, server_default=TransformType.DIRECT.value
    )
    rule: Mapped[str | None] = mapped_column(Text)
    # US-1701: the reusable rule this row uses; ``transform_type`` and ``rule`` are then a copy
    # of it. Checked at commit, so deleting a project can cascade to both in any order.
    rule_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("mapping_rule.id", deferrable=True, initially="DEFERRED")
    )
    # US-405: a free-text note for anyone reading the row. A direct row with no sources is
    # kept while it has a note or any question record (US-2101/US-2108).
    note: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        # One mapping per target field in a hop; the grid has one row per target field.
        Index(
            "mapping_hop_target_key",
            source_node_id,
            target_node_id,
            target_field_id,
            unique=True,
        ),
        Index("mapping_flow_id_idx", flow_id),
        Index("mapping_target_node_id_idx", target_node_id),
        Index("mapping_target_field_id_idx", target_field_id),
        Index("mapping_rule_id_idx", rule_id),
        CheckConstraint(f"transform_type IN ({_TYPES})", name="transform_type"),
        CheckConstraint("source_node_id <> target_node_id", name="distinct_nodes"),
    )


class MappingSource(Base):
    """A source field of a mapping, in the order the user picked them (concat reads them so)."""

    __tablename__ = "mapping_source"

    mapping_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("mapping.id", ondelete="CASCADE"), primary_key=True
    )
    position: Mapped[int] = mapped_column(SmallInteger, primary_key=True)
    field_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("field.id", ondelete="RESTRICT"))

    __table_args__ = (
        Index("mapping_source_field_key", mapping_id, field_id, unique=True),
        Index("mapping_source_field_id_idx", field_id),
        CheckConstraint("position >= 1", name="position"),
    )
