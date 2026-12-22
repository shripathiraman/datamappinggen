"""US-1802: Reusable project-scoped and global Import Profiles."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import CheckConstraint, ForeignKey, Index, Integer, String, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from src.audit import AuditMixin
from src.database import Base


class ImportProfile(AuditMixin, Base):
    __tablename__ = "import_profile"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(128))
    import_kind: Mapped[str] = mapped_column(String(16))
    scope: Mapped[str] = mapped_column(String(16), default="project", server_default="project")
    project_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("project.id", ondelete="CASCADE"), nullable=True
    )
    sheet_selector: Mapped[str | None] = mapped_column(String(128), nullable=True)
    header_row: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    column_map: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")
    defaults: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")
    options: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict, server_default="{}")

    __table_args__ = (
        CheckConstraint("import_kind IN ('fields', 'mappings')", name="import_kind"),
        CheckConstraint("scope IN ('project', 'global')", name="scope"),
        CheckConstraint(
            "(scope = 'project' AND project_id IS NOT NULL) OR "
            "(scope = 'global' AND project_id IS NULL)",
            name="scope_project",
        ),
        CheckConstraint("header_row >= 1", name="header_row"),
        Index(
            "import_profile_project_name_key",
            project_id,
            import_kind,
            text("lower(name)"),
            unique=True,
            postgresql_where=text("scope = 'project'"),
        ),
        Index(
            "import_profile_global_name_key",
            import_kind,
            text("lower(name)"),
            unique=True,
            postgresql_where=text("scope = 'global'"),
        ),
        Index("import_profile_project_id_idx", project_id),
    )
