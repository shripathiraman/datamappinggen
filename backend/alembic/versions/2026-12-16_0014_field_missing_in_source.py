"""field missing_in_source flag for schema drift (US-604)

Revision ID: d5f9b2c8e304
Revises: c4e8a1b7d203
Create Date: 2026-12-16 12:05:00+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "d5f9b2c8e304"
down_revision: str | None = "c4e8a1b7d203"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "field",
        sa.Column("missing_in_source", sa.Boolean(), server_default="false", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("field", "missing_in_source")
