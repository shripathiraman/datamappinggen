"""field.business_name and its search index (US-2207)

Revision ID: d7f5b0c43e26
Revises: c6e4a9b32d15
Create Date: 2026-12-23 09:00:00+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "d7f5b0c43e26"
down_revision: str | None = "c6e4a9b32d15"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("field", sa.Column("business_name", sa.String(256), nullable=True))
    op.create_index(
        "field_business_name_trgm_idx",
        "field",
        ["business_name"],
        postgresql_using="gin",
        postgresql_ops={"business_name": "gin_trgm_ops"},
    )


def downgrade() -> None:
    op.drop_index("field_business_name_trgm_idx", table_name="field")
    op.drop_column("field", "business_name")
