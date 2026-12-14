"""Shared catalogue (E2). Systems now; datasets (US-202) and fields (US-203/204) hang off
``system.id`` later, so every flow node points at one shared definition."""

import uuid

from sqlalchemy import CheckConstraint, Index, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from src.audit import AuditMixin
from src.catalogue.constants import SystemKind
from src.database import Base

_KINDS = ", ".join(f"'{k.value}'" for k in SystemKind)


class System(AuditMixin, Base):
    __tablename__ = "system"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(128))
    kind: Mapped[str] = mapped_column(String(16))
    owner: Mapped[str | None] = mapped_column(String(128))
    description: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        # "CRM" and "crm" are the same system (US-201).
        Index("system_name_lower_key", func.lower(name), unique=True),
        CheckConstraint(f"kind IN ({_KINDS})", name="kind"),
    )
