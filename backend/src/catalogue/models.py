"""Shared catalogue (E2): systems, and the datasets they expose (US-202). Fields (US-203/204)
hang off ``dataset.id`` later, so every flow node points at one shared definition."""

import uuid

from sqlalchemy import CheckConstraint, ForeignKey, Index, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from src.audit import AuditMixin
from src.catalogue.constants import DatasetKind, SystemKind
from src.database import Base

_KINDS = ", ".join(f"'{k.value}'" for k in SystemKind)
_DATASET_KINDS = ", ".join(f"'{k.value}'" for k in DatasetKind)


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


class Dataset(AuditMixin, Base):
    """A table, view, endpoint, screen, file or message of one system. Fields group under it."""

    __tablename__ = "dataset"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    # Deleting a system takes its datasets with it; the system delete guard already refuses
    # while any flow maps them.
    system_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("system.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(128))
    kind: Mapped[str] = mapped_column(String(16))
    physical_name: Mapped[str | None] = mapped_column(String(512))
    description: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        # Names are unique per system, ignoring case, like system names (US-202).
        Index("dataset_system_name_lower_key", system_id, func.lower(name), unique=True),
        CheckConstraint(f"kind IN ({_DATASET_KINDS})", name="kind"),
    )
