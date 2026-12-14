"""mappings (US-401)

One mapping per target field of a hop (two adjacent nodes), with its ordered source fields.
Mappings CASCADE with their flow and nodes; catalogue fields are only referenced (RESTRICT).

Revision ID: fad7d93e611c
Revises: 27711873784b
Create Date: 2026-12-14 17:30:39.153931+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "fad7d93e611c"
down_revision: str | None = "27711873784b"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "mapping",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("flow_id", sa.Uuid(), nullable=False),
        sa.Column("source_node_id", sa.Uuid(), nullable=False),
        sa.Column("target_node_id", sa.Uuid(), nullable=False),
        sa.Column("target_field_id", sa.Uuid(), nullable=False),
        sa.Column("transform_type", sa.String(length=16), server_default="direct", nullable=False),
        sa.Column("rule", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("created_by_id", sa.Uuid(), nullable=True),
        sa.Column("updated_by_id", sa.Uuid(), nullable=True),
        sa.CheckConstraint(
            "transform_type IN ('direct', 'concat', 'lookup', 'constant', 'expression')",
            name=op.f("mapping_transform_type_check"),
        ),
        sa.CheckConstraint(
            "source_node_id <> target_node_id", name=op.f("mapping_distinct_nodes_check")
        ),
        sa.ForeignKeyConstraint(
            ["created_by_id"],
            ["app_user.id"],
            name=op.f("mapping_created_by_id_fkey"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["flow_id"], ["flow.id"], name=op.f("mapping_flow_id_fkey"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["source_node_id"],
            ["flow_node.id"],
            name=op.f("mapping_source_node_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["target_field_id"],
            ["field.id"],
            name=op.f("mapping_target_field_id_fkey"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["target_node_id"],
            ["flow_node.id"],
            name=op.f("mapping_target_node_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["updated_by_id"],
            ["app_user.id"],
            name=op.f("mapping_updated_by_id_fkey"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("mapping_pkey")),
    )
    op.create_index("mapping_flow_id_idx", "mapping", ["flow_id"], unique=False)
    op.create_index(
        "mapping_hop_target_key",
        "mapping",
        ["source_node_id", "target_node_id", "target_field_id"],
        unique=True,
    )
    op.create_index("mapping_target_field_id_idx", "mapping", ["target_field_id"], unique=False)
    op.create_index("mapping_target_node_id_idx", "mapping", ["target_node_id"], unique=False)
    op.create_table(
        "mapping_source",
        sa.Column("mapping_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.SmallInteger(), nullable=False),
        sa.Column("field_id", sa.Uuid(), nullable=False),
        sa.CheckConstraint("position >= 1", name=op.f("mapping_source_position_check")),
        sa.ForeignKeyConstraint(
            ["field_id"],
            ["field.id"],
            name=op.f("mapping_source_field_id_fkey"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["mapping_id"],
            ["mapping.id"],
            name=op.f("mapping_source_mapping_id_fkey"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("mapping_id", "position", name=op.f("mapping_source_pkey")),
    )
    op.create_index("mapping_source_field_id_idx", "mapping_source", ["field_id"], unique=False)
    op.create_index(
        "mapping_source_field_key", "mapping_source", ["mapping_id", "field_id"], unique=True
    )


def downgrade() -> None:
    op.drop_index("mapping_source_field_key", table_name="mapping_source")
    op.drop_index("mapping_source_field_id_idx", table_name="mapping_source")
    op.drop_table("mapping_source")
    op.drop_index("mapping_target_node_id_idx", table_name="mapping")
    op.drop_index("mapping_target_field_id_idx", table_name="mapping")
    op.drop_index("mapping_hop_target_key", table_name="mapping")
    op.drop_index("mapping_flow_id_idx", table_name="mapping")
    op.drop_table("mapping")
