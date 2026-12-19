"""field.sensitive flag for personal or sensitive data (US-2201)

Revision ID: b9d4f6a2c738
Revises: a8c3e5f1b627
Create Date: 2026-12-19 18:30:00+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "b9d4f6a2c738"
down_revision: str | None = "a8c3e5f1b627"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "field",
        sa.Column("sensitive", sa.Boolean(), server_default="false", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("field", "sensitive")
