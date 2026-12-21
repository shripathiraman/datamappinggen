"""drop legacy mapping.open_question column and index (US-2108)

Migrates any remaining mapping rows where open_question=true with no question record yet
into an Open question before dropping the column.

Revision ID: f3b8d0e6a172
Revises: e2a7c9d5f061
Create Date: 2026-12-20 22:22:00+00:00
"""

import uuid
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "f3b8d0e6a172"
down_revision: str | None = "e2a7c9d5f061"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_FALLBACK_TEXT = "Open question (migrated from flag)"


def upgrade() -> None:
    conn = op.get_bind()
    rows = conn.execute(
        sa.text(
            """
            SELECT m.id, m.note, m.created_by_id, m.updated_by_id, m.created_at, m.updated_at
            FROM mapping m
            WHERE m.open_question = true
              AND NOT EXISTS (SELECT 1 FROM question q WHERE q.mapping_id = m.id)
            """
        )
    ).mappings()

    question_table = sa.table(
        "question",
        sa.column("id", sa.Uuid()),
        sa.column("target_type", sa.String()),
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
            "target_type": "mapping",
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

    op.drop_index("mapping_open_question_idx", table_name="mapping")
    op.drop_column("mapping", "open_question")


def downgrade() -> None:
    op.add_column(
        "mapping",
        sa.Column("open_question", sa.Boolean(), server_default="false", nullable=False),
    )
    op.create_index(
        "mapping_open_question_idx",
        "mapping",
        ["flow_id"],
        postgresql_where=sa.text("open_question"),
    )
    op.execute(
        """
        UPDATE mapping m
        SET open_question = true
        WHERE EXISTS (
            SELECT 1 FROM question q
            WHERE q.mapping_id = m.id AND q.status = 'open'
        )
        """
    )
