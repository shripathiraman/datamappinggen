"""Open questions as first-class records (US-2101).

Each question belongs to a mapping row and keeps its text, asker, status and answer as history.
Closing or marking a question won't fix never deletes it.
"""

import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String, Text, func
from sqlalchemy import text as sa_text
from sqlalchemy.orm import Mapped, mapped_column

from src.audit import AuditMixin
from src.database import Base
from src.questions.constants import QuestionStatus

_STATUSES = ", ".join(f"'{s.value}'" for s in QuestionStatus)


class Question(AuditMixin, Base):
    __tablename__ = "question"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    mapping_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("mapping.id", ondelete="CASCADE"), nullable=False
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

    __table_args__ = (
        Index("question_mapping_id_idx", mapping_id),
        Index(
            "question_open_mapping_idx",
            mapping_id,
            postgresql_where=sa_text("status = 'open'"),
        ),
        CheckConstraint(f"status IN ({_STATUSES})", name="question_status"),
    )
