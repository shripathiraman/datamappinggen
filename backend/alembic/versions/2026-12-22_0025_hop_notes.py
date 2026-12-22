"""add flow_hop_note and move flow_edge.condition_expr into it (US-2203)

Revision ID: c6e4a9b32d15
Revises: b5d3f8a21c04
Create Date: 2026-12-22 20:00:00+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "c6e4a9b32d15"
down_revision: str | None = "b5d3f8a21c04"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "flow_hop_note",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("flow_id", sa.Uuid(), nullable=False),
        sa.Column("source_node_id", sa.Uuid(), nullable=False),
        sa.Column("target_node_id", sa.Uuid(), nullable=False),
        sa.Column("filter_text", sa.Text(), nullable=True),
        sa.Column("join_text", sa.Text(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("created_by_id", sa.Uuid(), nullable=True),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("updated_by_id", sa.Uuid(), nullable=True),
        sa.ForeignKeyConstraint(["created_by_id"], ["app_user.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["updated_by_id"], ["app_user.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["flow_id"], ["flow.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["source_node_id"], ["flow_node.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["target_node_id"], ["flow_node.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("source_node_id", "target_node_id", name="flow_hop_note_pair_key"),
    )
    op.create_index("flow_hop_note_flow_id_idx", "flow_hop_note", ["flow_id"])
    op.create_index("flow_hop_note_target_node_id_idx", "flow_hop_note", ["target_node_id"])
    op.execute(
        "INSERT INTO flow_hop_note (id, flow_id, source_node_id, target_node_id, filter_text,"
        " created_at, created_by_id, updated_at, updated_by_id)"
        " SELECT gen_random_uuid(), flow_id, source_node_id, target_node_id, condition_expr,"
        " created_at, created_by_id, updated_at, updated_by_id"
        " FROM flow_edge WHERE NULLIF(btrim(condition_expr), '') IS NOT NULL"
    )
    op.drop_column("flow_edge", "condition_expr")


def downgrade() -> None:
    op.add_column("flow_edge", sa.Column("condition_expr", sa.Text(), nullable=True))
    op.execute(
        "UPDATE flow_edge e SET condition_expr = n.filter_text FROM flow_hop_note n"
        " WHERE n.source_node_id = e.source_node_id AND n.target_node_id = e.target_node_id"
    )
    op.drop_index("flow_hop_note_target_node_id_idx", table_name="flow_hop_note")
    op.drop_index("flow_hop_note_flow_id_idx", table_name="flow_hop_note")
    op.drop_table("flow_hop_note")
