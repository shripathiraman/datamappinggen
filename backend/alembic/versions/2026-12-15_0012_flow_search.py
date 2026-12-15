"""flow search trigram indexes (US-701)

Revision ID: 9a3c4e8b2f10
Revises: 5d2f9a7c1b34
Create Date: 2026-12-15 14:50:00+00:00
"""

from collections.abc import Sequence

from alembic import op

revision: str = "9a3c4e8b2f10"
down_revision: str | None = "5d2f9a7c1b34"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Trigram GIN indexes keep partial case-insensitive ILIKE '%q%' fast on flows.
FLOW_COLUMNS = ("name", "description")


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    for c in FLOW_COLUMNS:
        op.create_index(
            f"flow_{c}_trgm_idx",
            "flow",
            [c],
            postgresql_using="gin",
            postgresql_ops={c: "gin_trgm_ops"},
        )


def downgrade() -> None:
    for c in FLOW_COLUMNS:
        op.drop_index(f"flow_{c}_trgm_idx", table_name="flow")
