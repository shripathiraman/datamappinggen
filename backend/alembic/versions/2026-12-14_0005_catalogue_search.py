"""catalogue search trigram indexes (US-206)

Revision ID: 5e2b9c1d7a40
Revises: a214236780ed
Create Date: 2026-12-14 13:30:00+00:00
"""

from collections.abc import Sequence

from alembic import op

revision: str = "5e2b9c1d7a40"
down_revision: str | None = "a214236780ed"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# "Contains" filters (ILIKE '%q%') can't use a b-tree; trigram GIN indexes keep them fast.
INDEXES = {
    "system": ("name", "description"),
    "dataset": ("name", "physical_name", "description"),
    "field": ("name", "path", "description"),
}


def upgrade() -> None:
    # pg_trgm ships with PostgreSQL and is a trusted extension, so the database owner can add it.
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    for table, columns in INDEXES.items():
        for c in columns:
            op.create_index(
                f"{table}_{c}_trgm_idx",
                table,
                [c],
                postgresql_using="gin",
                postgresql_ops={c: "gin_trgm_ops"},
            )


def downgrade() -> None:
    for table, columns in INDEXES.items():
        for c in columns:
            op.drop_index(f"{table}_{c}_trgm_idx", table_name=table)
    # The extension stays: other objects may have started to use it.
