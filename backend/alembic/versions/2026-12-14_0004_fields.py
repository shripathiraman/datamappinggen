"""catalogue fields (US-203, ADR-0002)

Revision ID: a214236780ed
Revises: c31194a5b605
Create Date: 2026-12-14 11:40:56.407904+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "a214236780ed"
down_revision: str | None = "c31194a5b605"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "field",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("dataset_id", sa.Uuid(), nullable=False),
        sa.Column("parent_field_id", sa.Uuid(), nullable=True),
        sa.Column("name", sa.String(length=256), nullable=False),
        sa.Column("path", sa.String(length=2048), nullable=False),
        sa.Column("is_array", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("data_type", sa.String(length=64), nullable=False),
        sa.Column("length", sa.Integer(), nullable=True),
        sa.Column("precision", sa.Integer(), nullable=True),
        sa.Column("scale", sa.Integer(), nullable=True),
        sa.Column("nullable", sa.Boolean(), server_default="true", nullable=False),
        sa.Column("is_key", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("example", sa.Text(), nullable=True),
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
            "(length IS NULL OR length >= 0) AND (precision IS NULL OR precision >= 0) AND (scale IS NULL OR scale >= 0)",
            name=op.f("field_sizes_check"),
        ),
        sa.ForeignKeyConstraint(
            ["created_by_id"],
            ["app_user.id"],
            name=op.f("field_created_by_id_fkey"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["dataset_id"], ["dataset.id"], name=op.f("field_dataset_id_fkey"), ondelete="RESTRICT"
        ),
        sa.ForeignKeyConstraint(
            ["parent_field_id"],
            ["field.id"],
            name=op.f("field_parent_field_id_fkey"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["updated_by_id"],
            ["app_user.id"],
            name=op.f("field_updated_by_id_fkey"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("field_pkey")),
    )
    op.create_index("field_dataset_path_key", "field", ["dataset_id", "path"], unique=True)
    op.create_index("field_parent_field_id_idx", "field", ["parent_field_id"], unique=False)


def downgrade() -> None:
    op.drop_index("field_parent_field_id_idx", table_name="field")
    op.drop_index("field_dataset_path_key", table_name="field")
    op.drop_table("field")
