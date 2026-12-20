"""question table for first-class open questions (US-2101)

Migrates existing mapping rows with open_question=true into one Open question each,
using the row's note as the text (or a fallback when the note is blank).

Revision ID: c0e5a7b3d849
Revises: b9d4f6a2c738
Create Date: 2026-12-20 11:40:00+00:00
"""

import uuid
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "c0e5a7b3d849"
down_revision: str | None = "b9d4f6a2c738"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_FALLBACK_TEXT = "Open question (migrated from flag)"


def upgrade() -> None:
    op.create_table(
        "question",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("mapping_id", sa.Uuid(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("status", sa.String(length=16), server_default="open", nullable=False),
        sa.Column("answer", sa.Text(), nullable=True),
        sa.Column("asked_by_id", sa.Uuid(), nullable=True),
        sa.Column(
            "asked_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("answered_by_id", sa.Uuid(), nullable=True),
        sa.Column("answered_at", sa.DateTime(timezone=True), nullable=True),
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
            "status IN ('open', 'answered', 'closed', 'wont_fix')",
            name="question_status",
        ),
        sa.ForeignKeyConstraint(["mapping_id"], ["mapping.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["asked_by_id"], ["app_user.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["answered_by_id"], ["app_user.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["created_by_id"], ["app_user.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["updated_by_id"], ["app_user.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("question_mapping_id_idx", "question", ["mapping_id"])
    op.create_index(
        "question_open_mapping_idx",
        "question",
        ["mapping_id"],
        postgresql_where=sa.text("status = 'open'"),
    )

    conn = op.get_bind()
    rows = conn.execute(
        sa.text(
            """
            SELECT id, note, created_by_id, updated_by_id, created_at, updated_at
            FROM mapping
            WHERE open_question = true
            """
        )
    ).mappings()

    question_table = sa.table(
        "question",
        sa.column("id", sa.Uuid()),
        sa.column("mapping_id", sa.Uuid()),
        sa.column("text", sa.Text()),
        sa.column("status", sa.String()),
        sa.column("answer", sa.Text()),
        sa.column("asked_by_id", sa.Uuid()),
        sa.column("asked_at", sa.DateTime(timezone=True)),
        sa.column("created_by_id", sa.Uuid()),
        sa.column("updated_by_id", sa.Uuid()),
        sa.column("created_at", sa.DateTime(timezone=True)),
        sa.column("updated_at", sa.DateTime(timezone=True)),
    )

    inserts = [
        {
            "id": uuid.uuid4(),
            "mapping_id": row["id"],
            "text": (row["note"] or "").strip() or _FALLBACK_TEXT,
            "status": "open",
            "answer": None,
            "asked_by_id": row["updated_by_id"] or row["created_by_id"],
            "asked_at": row["updated_at"] or row["created_at"],
            "created_by_id": row["created_by_id"],
            "updated_by_id": row["updated_by_id"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }
        for row in rows
    ]
    if inserts:
        op.bulk_insert(question_table, inserts)


def downgrade() -> None:
    op.drop_index("question_open_mapping_idx", table_name="question")
    op.drop_index("question_mapping_id_idx", table_name="question")
    op.drop_table("question")
