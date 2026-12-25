"""mapping_rule and mapping.rule_id: reusable transformation rules (US-1701)

Revision ID: f9b7d2e65a48
Revises: e8a6c1d54f37
Create Date: 2026-12-25 06:30:00+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "f9b7d2e65a48"
down_revision: str | None = "e8a6c1d54f37"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "mapping_rule",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=128), nullable=False),
        sa.Column("transform_type", sa.String(length=16), nullable=False),
        sa.Column("rule", sa.Text(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("created_by_id", sa.Uuid(), nullable=True),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("updated_by_id", sa.Uuid(), nullable=True),
        sa.CheckConstraint(
            "transform_type IN ('concat', 'constant', 'expression')", name="transform_type"
        ),
        sa.ForeignKeyConstraint(["created_by_id"], ["app_user.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["updated_by_id"], ["app_user.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["project_id"], ["project.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "mapping_rule_project_name_lower_key",
        "mapping_rule",
        ["project_id", sa.literal_column("lower(name)")],
        unique=True,
    )
    op.add_column("mapping", sa.Column("rule_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        "mapping_rule_id_fkey",
        "mapping",
        "mapping_rule",
        ["rule_id"],
        ["id"],
        deferrable=True,
        initially="DEFERRED",
    )
    op.create_index("mapping_rule_id_idx", "mapping", ["rule_id"])


def downgrade() -> None:
    op.drop_index("mapping_rule_id_idx", table_name="mapping")
    op.drop_constraint("mapping_rule_id_fkey", "mapping", type_="foreignkey")
    op.drop_column("mapping", "rule_id")
    op.drop_index("mapping_rule_project_name_lower_key", table_name="mapping_rule")
    op.drop_table("mapping_rule")
