"""project_member, system_project and app_user.all_projects (US-903)

Existing data: a project goes to the person who created it, as its Owner, while that account is
active. A system is linked to every project whose flows or reusable lookups use it. What is left
over (no active creator, or unused) is for admins only, until they add someone.

Revision ID: d7e5a1b90c42
Revises: b3d9f4a07c61
Create Date: 2026-12-25 10:00:00+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "d7e5a1b90c42"
down_revision: str | None = "b3d9f4a07c61"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "app_user",
        sa.Column("all_projects", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_table(
        "project_member",
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("role", sa.String(16), nullable=False),
        sa.CheckConstraint(
            "role IN ('viewer', 'editor', 'owner')", name=op.f("project_member_role_check")
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["project.id"],
            name=op.f("project_member_project_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["app_user.id"],
            name=op.f("project_member_user_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("project_id", "user_id", name=op.f("project_member_pkey")),
    )
    op.create_index(op.f("project_member_user_id_idx"), "project_member", ["user_id"])
    op.create_table(
        "system_project",
        sa.Column("system_id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.ForeignKeyConstraint(
            ["system_id"],
            ["system.id"],
            name=op.f("system_project_system_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["project.id"],
            name=op.f("system_project_project_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("system_id", "project_id", name=op.f("system_project_pkey")),
    )
    op.create_index(op.f("system_project_project_id_idx"), "system_project", ["project_id"])

    op.execute(
        "INSERT INTO project_member (project_id, user_id, role) "
        "SELECT p.id, u.id, 'owner' FROM project p "
        "JOIN app_user u ON u.id = p.created_by_id AND u.is_active"
    )
    op.execute(
        "INSERT INTO system_project (system_id, project_id) "
        "SELECT d.system_id, f.project_id FROM flow f "
        "JOIN flow_node n ON n.flow_id = f.id JOIN dataset d ON d.id = n.dataset_id "
        "UNION "
        "SELECT d.system_id, r.project_id FROM mapping_rule r "
        "JOIN dataset d ON d.id = r.reference_dataset_id"
    )


def downgrade() -> None:
    op.drop_table("system_project")
    op.drop_table("project_member")
    op.drop_column("app_user", "all_projects")
