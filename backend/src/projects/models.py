"""Projects and flows (E3). A project groups the flows of one initiative (US-301).

Flows are created by US-302; the table exists now so a project can count and delete them.
Deleting a project deletes its flows (US-301 AC2, ON DELETE CASCADE). E4's mapping and E3's
node tables must hang off ``flow.id`` with ON DELETE CASCADE too, so the same delete removes
them, while catalogue rows stay (they are only referenced, never owned).
"""

import uuid

from sqlalchemy import CheckConstraint, ForeignKey, Index, SmallInteger, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from src.audit import AuditMixin
from src.database import Base
from src.projects.constants import SCENARIOS, FlowStatus

_STATUSES = ", ".join(f"'{s.value}'" for s in FlowStatus)
_SCENARIOS = ", ".join(str(s) for s in SCENARIOS)


class Project(AuditMixin, Base):
    __tablename__ = "project"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(128))
    description: Mapped[str | None] = mapped_column(Text)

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

    __table_args__ = (
        Index("flow_project_name_lower_key", project_id, func.lower(name), unique=True),
        CheckConstraint(f"status IN ({_STATUSES})", name="status"),
        CheckConstraint(f"scenario IS NULL OR scenario IN ({_SCENARIOS})", name="scenario"),
    )
