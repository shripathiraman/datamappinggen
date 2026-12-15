"""mark sample catalogue and project records (US-106)

Revision ID: 5d2f9a7c1b34
Revises: 8c41d2e6f0a3
Create Date: 2026-12-15 00:00:00.000000+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "5d2f9a7c1b34"
down_revision: str | None = "8c41d2e6f0a3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    for table in ("system", "dataset", "field", "project"):
        op.add_column(
            table,
            sa.Column("is_sample", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        )


def downgrade() -> None:
    for table in ("project", "field", "dataset", "system"):
        op.drop_column(table, "is_sample")
