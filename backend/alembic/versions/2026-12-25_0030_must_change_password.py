"""app_user.must_change_password (US-905)

Existing accounts keep working: nobody is asked to change a password they already use.

Revision ID: b3d9f4a07c61
Revises: a1c8e3f76b59
Create Date: 2026-12-25 08:00:00+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "b3d9f4a07c61"
down_revision: str | None = "a1c8e3f76b59"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "app_user",
        sa.Column("must_change_password", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    op.drop_column("app_user", "must_change_password")
