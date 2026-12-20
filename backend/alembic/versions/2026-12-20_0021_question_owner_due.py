"""add owner_user_id, owner_text and due_date to question (US-2103)

Revision ID: e2a7c9d5f061
Revises: d1f6b8c4e950
Create Date: 2026-12-20 17:22:00+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "e2a7c9d5f061"
down_revision: str | None = "d1f6b8c4e950"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("question", sa.Column("owner_user_id", sa.Uuid(), nullable=True))
    op.add_column("question", sa.Column("owner_text", sa.String(length=200), nullable=True))
    op.add_column("question", sa.Column("due_date", sa.Date(), nullable=True))
    op.create_foreign_key(
        "question_owner_user_id_fkey",
        "question",
        "app_user",
        ["owner_user_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index("question_owner_user_id_idx", "question", ["owner_user_id"])
    op.create_check_constraint(
        "question_single_owner",
        "question",
        "NOT (owner_user_id IS NOT NULL AND owner_text IS NOT NULL)",
    )


def downgrade() -> None:
    op.drop_constraint("question_single_owner", "question", type_="check")
    op.drop_index("question_owner_user_id_idx", table_name="question")
    op.drop_constraint("question_owner_user_id_fkey", "question", type_="foreignkey")
    op.drop_column("question", "due_date")
    op.drop_column("question", "owner_text")
    op.drop_column("question", "owner_user_id")
