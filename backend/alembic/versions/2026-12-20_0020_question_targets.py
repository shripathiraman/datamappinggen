"""extend question table to support mapping, hop, flow, field and dataset targets (US-2102)

Revision ID: d1f6b8c4e950
Revises: c0e5a7b3d849
Create Date: 2026-12-20 14:40:00+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "d1f6b8c4e950"
down_revision: str | None = "c0e5a7b3d849"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_SINGLE_TARGET_CHECK = (
    "(target_type = 'mapping' AND mapping_id IS NOT NULL AND flow_id IS NULL "
    "AND source_node_id IS NULL AND target_node_id IS NULL AND field_id IS NULL "
    "AND dataset_id IS NULL) OR "
    "(target_type = 'hop' AND mapping_id IS NULL AND flow_id IS NOT NULL "
    "AND source_node_id IS NOT NULL AND target_node_id IS NOT NULL "
    "AND source_node_id <> target_node_id AND field_id IS NULL AND dataset_id IS NULL) OR "
    "(target_type = 'flow' AND mapping_id IS NULL AND flow_id IS NOT NULL "
    "AND source_node_id IS NULL AND target_node_id IS NULL AND field_id IS NULL "
    "AND dataset_id IS NULL) OR "
    "(target_type = 'field' AND mapping_id IS NULL AND flow_id IS NULL "
    "AND source_node_id IS NULL AND target_node_id IS NULL AND field_id IS NOT NULL "
    "AND dataset_id IS NULL) OR "
    "(target_type = 'dataset' AND mapping_id IS NULL AND flow_id IS NULL "
    "AND source_node_id IS NULL AND target_node_id IS NULL AND field_id IS NULL "
    "AND dataset_id IS NOT NULL)"
)


def upgrade() -> None:
    op.add_column(
        "question",
        sa.Column("target_type", sa.String(length=16), server_default="mapping", nullable=False),
    )
    op.alter_column("question", "mapping_id", existing_type=sa.Uuid(), nullable=True)
    op.add_column("question", sa.Column("flow_id", sa.Uuid(), nullable=True))
    op.add_column("question", sa.Column("source_node_id", sa.Uuid(), nullable=True))
    op.add_column("question", sa.Column("target_node_id", sa.Uuid(), nullable=True))
    op.add_column("question", sa.Column("field_id", sa.Uuid(), nullable=True))
    op.add_column("question", sa.Column("dataset_id", sa.Uuid(), nullable=True))

    op.create_foreign_key(
        "question_flow_id_fkey", "question", "flow", ["flow_id"], ["id"], ondelete="CASCADE"
    )
    op.create_foreign_key(
        "question_source_node_id_fkey",
        "question",
        "flow_node",
        ["source_node_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_foreign_key(
        "question_target_node_id_fkey",
        "question",
        "flow_node",
        ["target_node_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_foreign_key(
        "question_field_id_fkey", "question", "field", ["field_id"], ["id"], ondelete="CASCADE"
    )
    op.create_foreign_key(
        "question_dataset_id_fkey",
        "question",
        "dataset",
        ["dataset_id"],
        ["id"],
        ondelete="CASCADE",
    )

    op.create_index("question_flow_id_idx", "question", ["flow_id"])
    op.create_index("question_hop_nodes_idx", "question", ["source_node_id", "target_node_id"])
    op.create_index("question_field_id_idx", "question", ["field_id"])
    op.create_index("question_dataset_id_idx", "question", ["dataset_id"])

    op.create_check_constraint(
        "question_target_type",
        "question",
        "target_type IN ('mapping', 'hop', 'flow', 'field', 'dataset')",
    )
    op.create_check_constraint("question_single_target", "question", _SINGLE_TARGET_CHECK)


def downgrade() -> None:
    op.drop_constraint("question_single_target", "question", type_="check")
    op.drop_constraint("question_target_type", "question", type_="check")
    op.drop_index("question_dataset_id_idx", table_name="question")
    op.drop_index("question_field_id_idx", table_name="question")
    op.drop_index("question_hop_nodes_idx", table_name="question")
    op.drop_index("question_flow_id_idx", table_name="question")
    op.drop_constraint("question_dataset_id_fkey", "question", type_="foreignkey")
    op.drop_constraint("question_field_id_fkey", "question", type_="foreignkey")
    op.drop_constraint("question_target_node_id_fkey", "question", type_="foreignkey")
    op.drop_constraint("question_source_node_id_fkey", "question", type_="foreignkey")
    op.drop_constraint("question_flow_id_fkey", "question", type_="foreignkey")
    op.execute("DELETE FROM question WHERE target_type <> 'mapping'")
    op.drop_column("question", "dataset_id")
    op.drop_column("question", "field_id")
    op.drop_column("question", "target_node_id")
    op.drop_column("question", "source_node_id")
    op.drop_column("question", "flow_id")
    op.alter_column("question", "mapping_id", existing_type=sa.Uuid(), nullable=False)
    op.drop_column("question", "target_type")
