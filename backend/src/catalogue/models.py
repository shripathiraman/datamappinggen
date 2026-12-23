"""Shared catalogue (E2): systems, the datasets they expose (US-202) and their fields (US-203),
so every flow node points at one shared definition."""

import uuid

from sqlalchemy import Boolean, CheckConstraint, ForeignKey, Index, Integer, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from src.audit import AuditMixin
from src.catalogue.constants import DatasetKind, SystemKind
from src.database import Base


def trigram_indexes(table: str, *columns: str) -> list[Index]:
    """GIN trigram indexes so US-206's "contains" filter (ILIKE '%q%') stays fast at 100k+ rows."""
    return [
        Index(
            f"{table}_{c}_trgm_idx", c, postgresql_using="gin", postgresql_ops={c: "gin_trgm_ops"}
        )
        for c in columns
    ]


_KINDS = ", ".join(f"'{k.value}'" for k in SystemKind)
_DATASET_KINDS = ", ".join(f"'{k.value}'" for k in DatasetKind)


class System(AuditMixin, Base):
    __tablename__ = "system"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(128))
    kind: Mapped[str] = mapped_column(String(16))
    owner: Mapped[str | None] = mapped_column(String(128))
    description: Mapped[str | None] = mapped_column(Text)
    is_sample: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")

    __table_args__ = (
        # "CRM" and "crm" are the same system (US-201).
        Index("system_name_lower_key", func.lower(name), unique=True),
        *trigram_indexes("system", "name", "description"),
        CheckConstraint(f"kind IN ({_KINDS})", name="kind"),
    )


class Dataset(AuditMixin, Base):
    """A table, view, endpoint, screen, file or message of one system. Fields group under it."""

    __tablename__ = "dataset"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    # A system with datasets can't be deleted (the service says which); RESTRICT backs that up.
    system_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("system.id", ondelete="RESTRICT"))
    name: Mapped[str] = mapped_column(String(128))
    kind: Mapped[str] = mapped_column(String(16))
    physical_name: Mapped[str | None] = mapped_column(String(512))
    description: Mapped[str | None] = mapped_column(Text)
    is_sample: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")

    __table_args__ = (
        # Names are unique per system, ignoring case, like system names (US-202).
        Index("dataset_system_name_lower_key", system_id, func.lower(name), unique=True),
        *trigram_indexes("dataset", "name", "physical_name", "description"),
        CheckConstraint(f"kind IN ({_DATASET_KINDS})", name="kind"),
    )


class Field(AuditMixin, Base):
    """A column, attribute, JSON property or form input of one dataset (US-203, ADR-0002).

    Flat columns are top-level fields. Nested JSON keeps both a materialised ``path``
    (``order.items[].sku``) and a ``parent_field_id`` link; the service keeps them in step.
    """

    __tablename__ = "field"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    # A dataset with fields can't be deleted (decided 2026-12-14); RESTRICT backs that up.
    dataset_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("dataset.id", ondelete="RESTRICT"))
    # Likewise a field with nested children can't be deleted.
    parent_field_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("field.id", ondelete="RESTRICT")
    )
    name: Mapped[str] = mapped_column(String(256))
    path: Mapped[str] = mapped_column(String(2048))
    is_array: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    data_type: Mapped[str] = mapped_column(String(64))
    length: Mapped[int | None] = mapped_column(Integer)
    precision: Mapped[int | None] = mapped_column(Integer)
    scale: Mapped[int | None] = mapped_column(Integer)
    nullable: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    is_key: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # US-2201: holds personal or sensitive data (PII). Set by people only; imports from a
    # database or API schema start as no.
    sensitive: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # US-2207: the name business people use, for example "Customer email" for cust_eml_addr.
    business_name: Mapped[str | None] = mapped_column(String(256))
    description: Mapped[str | None] = mapped_column(Text)
    example: Mapped[str | None] = mapped_column(Text)
    # US-2202: free text, for example "A=Active; I=Inactive".
    allowed_values: Mapped[str | None] = mapped_column(Text)
    missing_in_source: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    is_sample: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")

    __table_args__ = (
        # One field per path in a dataset (ADR-0002). Case-sensitive: JSON keys are.
        Index("field_dataset_path_key", dataset_id, path, unique=True),
        Index("field_parent_field_id_idx", parent_field_id),
        *trigram_indexes("field", "name", "path", "description", "business_name", "allowed_values"),
        CheckConstraint(
            "(length IS NULL OR length >= 0) AND (precision IS NULL OR precision >= 0)"
            " AND (scale IS NULL OR scale >= 0)",
            name="sizes",
        ),
    )
