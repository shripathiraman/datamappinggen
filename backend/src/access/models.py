"""Who can see what (US-903): a project's members, and the projects a system belongs to."""

import uuid
from enum import StrEnum

from sqlalchemy import CheckConstraint, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from src.database import Base


class ProjectRole(StrEnum):
    VIEWER = "viewer"  # reads and exports
    EDITOR = "editor"  # flows, mappings, rules, questions, and the project's systems
    OWNER = "owner"  # also edits and deletes the project, and manages its members


_ROLES = ", ".join(f"'{r.value}'" for r in ProjectRole)


class ProjectMember(Base):
    __tablename__ = "project_member"

    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("project.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("app_user.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    role: Mapped[str] = mapped_column(String(16))

    __table_args__ = (CheckConstraint(f"role IN ({_ROLES})", name="role"),)


class SystemProject(Base):
    """A system belongs to the project it was added in; an admin can share it with more."""

    __tablename__ = "system_project"

    system_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("system.id", ondelete="CASCADE"), primary_key=True
    )
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("project.id", ondelete="CASCADE"), primary_key=True, index=True
    )
