"""mapping notes and open questions (US-405)

Adds a free-text ``note`` and an ``open_question`` flag to each mapping row. A row may now
exist with no sources and type ``direct`` when it only carries a note or an open question
(an unmapped target field someone has a question about); it doesn't count as mapped.

Revision ID: 8c41d2e6f0a3
Revises: 3b9e4c1d7a52
Create Date: 2026-12-15 05:00:00.000000+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "8c41d2e6f0a3"
down_revision: str | None = "3b9e4c1d7a52"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("mapping", sa.Column("note", sa.Text(), nullable=True))
    op.add_column(
        "mapping",
        sa.Column("open_question", sa.Boolean(), server_default="false", nullable=False),
    )
    # The flow's "Open questions" list reads only flagged rows.
    op.create_index(
        "mapping_open_question_idx",
        "mapping",
        ["flow_id"],
        postgresql_where=sa.text("open_question"),
    )


def downgrade() -> None:
    # Rows that only held a note or a question have nothing left: they go back to "not mapped".
    op.execute(
        "DELETE FROM mapping m WHERE m.transform_type = 'direct'"
        " AND NOT EXISTS (SELECT 1 FROM mapping_source s WHERE s.mapping_id = m.id)"
    )
    op.drop_index("mapping_open_question_idx", table_name="mapping")
    op.drop_column("mapping", "open_question")
    op.drop_column("mapping", "note")
