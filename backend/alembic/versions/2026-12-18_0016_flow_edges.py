"""add flow_edge table for N:1 and 1:N flow topologies (US-1601)

Revision ID: f7b2d4e0a516
Revises: e6a1c3d9f405
Create Date: 2026-12-18 07:45:00+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "f7b2d4e0a516"
down_revision: str | None = "e6a1c3d9f405"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "flow_edge",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("flow_id", sa.Uuid(), nullable=False),
        sa.Column("source_node_id", sa.Uuid(), nullable=False),
        sa.Column("target_node_id", sa.Uuid(), nullable=False),
        sa.Column("edge_label", sa.String(length=128), nullable=True),
        sa.Column("condition_expr", sa.Text(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("created_by_id", sa.Uuid(), nullable=True),
        sa.Column("updated_by_id", sa.Uuid(), nullable=True),
        sa.CheckConstraint("source_node_id <> target_node_id", name="flow_edge_distinct_nodes"),
        sa.ForeignKeyConstraint(["created_by_id"], ["app_user.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["flow_id"], ["flow.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["source_node_id"], ["flow_node.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["target_node_id"], ["flow_node.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["updated_by_id"], ["app_user.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "flow_id", "source_node_id", "target_node_id", name="flow_edge_pair_key"
        ),
    )
    op.create_index("flow_edge_flow_id_idx", "flow_edge", ["flow_id"])


def downgrade() -> None:
    op.drop_index("flow_edge_flow_id_idx", table_name="flow_edge")
    op.drop_table("flow_edge")
