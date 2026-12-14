"""flow nodes (US-302)

Nodes of a flow, created empty from a scenario template. They CASCADE with their flow
(so a project delete still removes them) and only reference catalogue datasets (RESTRICT).

Revision ID: 27711873784b
Revises: f3873d3eb0a9
Create Date: 2026-12-14 16:10:14.095856+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "27711873784b"
down_revision: str | None = "f3873d3eb0a9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "flow_node",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("flow_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.SmallInteger(), nullable=False),
        sa.Column("node_type", sa.String(length=8), nullable=False),
        sa.Column("dataset_id", sa.Uuid(), nullable=True),
        sa.Column("label", sa.String(length=128), nullable=True),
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
            "node_type IN ('UI', 'API', 'DB', 'File')", name=op.f("flow_node_node_type_check")
        ),
        sa.CheckConstraint("position >= 1", name=op.f("flow_node_position_check")),
        sa.ForeignKeyConstraint(
            ["created_by_id"],
            ["app_user.id"],
            name=op.f("flow_node_created_by_id_fkey"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["dataset_id"],
            ["dataset.id"],
            name=op.f("flow_node_dataset_id_fkey"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["flow_id"], ["flow.id"], name=op.f("flow_node_flow_id_fkey"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["updated_by_id"],
            ["app_user.id"],
            name=op.f("flow_node_updated_by_id_fkey"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("flow_node_pkey")),
        sa.UniqueConstraint(
            "flow_id",
            "position",
            deferrable=True,
            initially="DEFERRED",
            name="flow_node_position_key",
        ),
    )
    op.create_index(op.f("flow_node_dataset_id_idx"), "flow_node", ["dataset_id"], unique=False)


def downgrade() -> None:
    op.drop_index(op.f("flow_node_dataset_id_idx"), table_name="flow_node")
    op.drop_table("flow_node")
