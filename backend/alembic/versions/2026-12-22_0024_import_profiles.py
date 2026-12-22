"""add import_profile table for reusable import profiles (US-1802)

Revision ID: b5d3f8a21c04
Revises: a4c2e7f19b03
Create Date: 2026-12-22 05:40:00+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "b5d3f8a21c04"
down_revision: str | None = "a4c2e7f19b03"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "import_profile",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=128), nullable=False),
        sa.Column("import_kind", sa.String(length=16), nullable=False),
        sa.Column("scope", sa.String(length=16), server_default="project", nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=True),
        sa.Column("sheet_selector", sa.String(length=128), nullable=True),
        sa.Column("header_row", sa.Integer(), server_default="1", nullable=False),
        sa.Column(
            "column_map",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="{}",
            nullable=False,
        ),
        sa.Column(
            "defaults",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="{}",
            nullable=False,
        ),
        sa.Column(
            "options",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default="{}",
            nullable=False,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_by_id", sa.Uuid(), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_by_id", sa.Uuid(), nullable=True),
        sa.CheckConstraint(
            "import_kind IN ('fields', 'mappings')", name="import_profile_import_kind_check"
        ),
        sa.CheckConstraint("scope IN ('project', 'global')", name="import_profile_scope_check"),
        sa.CheckConstraint(
            "(scope = 'project' AND project_id IS NOT NULL) OR "
            "(scope = 'global' AND project_id IS NULL)",
            name="import_profile_scope_project_check",
        ),
        sa.CheckConstraint("header_row >= 1", name="import_profile_header_row_check"),
        sa.ForeignKeyConstraint(["created_by_id"], ["app_user.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["project_id"], ["project.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["updated_by_id"], ["app_user.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "import_profile_project_name_key",
        "import_profile",
        ["project_id", "import_kind", sa.text("lower(name)")],
        unique=True,
        postgresql_where=sa.text("scope = 'project'"),
    )
    op.create_index(
        "import_profile_global_name_key",
        "import_profile",
        ["import_kind", sa.text("lower(name)")],
        unique=True,
        postgresql_where=sa.text("scope = 'global'"),
    )
    op.create_index(
        "import_profile_project_id_idx",
        "import_profile",
        ["project_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("import_profile_project_id_idx", table_name="import_profile")
    op.drop_index("import_profile_global_name_key", table_name="import_profile")
    op.drop_index("import_profile_project_name_key", table_name="import_profile")
    op.drop_table("import_profile")
