"""support MySQL, SQL Server and Oracle connection engines (US-603)

Revision ID: e6a1c3d9f405
Revises: d5f9b2c8e304
Create Date: 2026-12-16 13:20:00+00:00
"""

from collections.abc import Sequence

from alembic import op

revision: str = "e6a1c3d9f405"
down_revision: str | None = "d5f9b2c8e304"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint(op.f("db_connection_engine_check"), "db_connection", type_="check")
    op.create_check_constraint(
        "engine",
        "db_connection",
        "engine IN ('postgres', 'mysql', 'sqlserver', 'oracle')",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("db_connection_engine_check"), "db_connection", type_="check")
    op.create_check_constraint(
        "engine",
        "db_connection",
        "engine IN ('postgres')",
    )
