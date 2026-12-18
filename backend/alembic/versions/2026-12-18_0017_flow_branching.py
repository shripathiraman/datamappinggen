"""add flow.branching so a branching flow with no edges stays branching (US-1601)

Revision ID: a8c3e5f1b627
Revises: f7b2d4e0a516
Create Date: 2026-12-18 21:00:00+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "a8c3e5f1b627"
down_revision: str | None = "f7b2d4e0a516"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "flow", sa.Column("branching", sa.Boolean(), server_default=sa.false(), nullable=False)
    )
    op.execute(
        "UPDATE flow SET branching = true WHERE EXISTS "
        "(SELECT 1 FROM flow_edge WHERE flow_edge.flow_id = flow.id)"
    )


def downgrade() -> None:
    op.drop_column("flow", "branching")
