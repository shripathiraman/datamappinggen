"""Open questions as first-class records (US-2101, US-2102).

Each question attaches to exactly one target (mapping row, hop, flow, catalogue field, or
dataset) via typed foreign keys and keeps its text, asker, status and answer as history.
"""

import uuid
from datetime import date, datetime

from sqlalchemy import CheckConstraint, Date, DateTime, ForeignKey, Index, String, Text, func
from sqlalchemy import text as sa_text
from sqlalchemy.orm import Mapped, mapped_column

from src.audit import AuditMixin
from src.database import Base
from src.questions.constants import QuestionStatus, QuestionTargetType

_STATUSES = ", ".join(f"'{s.value}'" for s in QuestionStatus)
_TARGETS = ", ".join(f"'{t.value}'" for t in QuestionTargetType)

_SINGLE_TARGET_CHECK = (
    "(target_type = 'mapping' AND mapping_id IS NOT NULL AND flow_id IS NULL "
    "AND source_node_id IS NULL AND target_node_id IS NULL AND field_id IS NULL "
    "AND dataset_id IS NULL) OR "
    "(target_type = 'hop' AND mapping_id IS NULL AND flow_id IS NOT NULL "
    "AND source_node_id IS NOT NULL AND target_node_id IS NOT NULL "
    "AND source_node_id <> target_node_id AND field_id IS NULL AND dataset_id IS NULL) OR "
    "(target_type = 'flow' AND mapping_id IS NULL AND flow_id IS NOT NULL "
    "AND source_node_id IS NULL AND target_node_id IS NULL AND field_id IS NULL "
    "AND dataset_id IS NULL) OR "
    "(target_type = 'field' AND mapping_id IS NULL AND flow_id IS NULL "
    "AND source_node_id IS NULL AND target_node_id IS NULL AND field_id IS NOT NULL "
    "AND dataset_id IS NULL) OR "
    "(target_type = 'dataset' AND mapping_id IS NULL AND flow_id IS NULL "
    "AND source_node_id IS NULL AND target_node_id IS NULL AND field_id IS NULL "
    "AND dataset_id IS NOT NULL)"
)


class Question(AuditMixin, Base):
    __tablename__ = "question"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    target_type: Mapped[str] = mapped_column(
        String(16),
        default=QuestionTargetType.MAPPING.value,
        server_default=QuestionTargetType.MAPPING.value,
        nullable=False,
    )
    mapping_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("mapping.id", ondelete="CASCADE"), nullable=True
    )
    flow_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("flow.id", ondelete="CASCADE"), nullable=True
    )
    source_node_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("flow_node.id", ondelete="CASCADE"), nullable=True
    )
    target_node_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("flow_node.id", ondelete="CASCADE"), nullable=True
    )
    field_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("field.id", ondelete="CASCADE"), nullable=True
    )
    dataset_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("dataset.id", ondelete="CASCADE"), nullable=True
    )
    text: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(
        String(16),
        default=QuestionStatus.OPEN.value,
        server_default=QuestionStatus.OPEN.value,
        nullable=False,
    )
    answer: Mapped[str | None] = mapped_column(Text, nullable=True)
    asked_by_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("app_user.id", ondelete="SET NULL"), nullable=True
    )
    asked_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    answered_by_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("app_user.id", ondelete="SET NULL"), nullable=True
    )
    answered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # US-2103: owner is either a user account or free text (e.g., a team name), plus due date.
    owner_user_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("app_user.id", ondelete="SET NULL"), nullable=True
    )
    owner_text: Mapped[str | None] = mapped_column(String(200), nullable=True)
    due_date: Mapped[date | None] = mapped_column(Date, nullable=True)

    __table_args__ = (
        Index("question_mapping_id_idx", mapping_id),
        Index(
            "question_open_mapping_idx",
            mapping_id,
            postgresql_where=sa_text("status = 'open'"),
        ),
        Index("question_flow_id_idx", flow_id),
        Index("question_hop_nodes_idx", source_node_id, target_node_id),
        Index("question_field_id_idx", field_id),
        Index("question_dataset_id_idx", dataset_id),
        Index("question_owner_user_id_idx", owner_user_id),
        CheckConstraint(f"status IN ({_STATUSES})", name="question_status"),
        CheckConstraint(f"target_type IN ({_TARGETS})", name="question_target_type"),
        CheckConstraint(_SINGLE_TARGET_CHECK, name="question_single_target"),
        CheckConstraint(
            "NOT (owner_user_id IS NOT NULL AND owner_text IS NOT NULL)",
            name="question_single_owner",
        ),
    )
