"""field.allowed_values and its search index (US-2202)

Revision ID: e8a6c1d54f37
Revises: d7f5b0c43e26
Create Date: 2026-12-23 09:40:00+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "e8a6c1d54f37"
down_revision: str | None = "d7f5b0c43e26"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("field", sa.Column("allowed_values", sa.Text(), nullable=True))
    op.create_index(
        "field_allowed_values_trgm_idx",
        "field",
        ["allowed_values"],
        postgresql_using="gin",
        postgresql_ops={"allowed_values": "gin_trgm_ops"},
    )


def downgrade() -> None:
    op.drop_index("field_allowed_values_trgm_idx", table_name="field")
    op.drop_column("field", "allowed_values")
