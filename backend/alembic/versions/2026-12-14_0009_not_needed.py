"""not needed (US-403)

Adds ``not_needed`` to the mapping transform types: a target field deliberately left empty,
with its reason in ``rule``. It counts as complete, like a mapping.

Revision ID: 3b9e4c1d7a52
Revises: fad7d93e611c
Create Date: 2026-12-14 21:00:00.000000+00:00
"""

from collections.abc import Sequence

from alembic import op

revision: str = "3b9e4c1d7a52"
down_revision: str | None = "fad7d93e611c"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_NAME = "mapping_transform_type_check"
_OLD = "'direct', 'concat', 'lookup', 'constant', 'expression'"
_NEW = f"{_OLD}, 'not_needed'"


def upgrade() -> None:
    op.drop_constraint(op.f(_NAME), "mapping", type_="check")
    op.create_check_constraint(op.f(_NAME), "mapping", f"transform_type IN ({_NEW})")


def downgrade() -> None:
    # A not-needed row has no sources and no other type fits it: it goes back to "not mapped".
    op.execute("DELETE FROM mapping WHERE transform_type = 'not_needed'")
    op.drop_constraint(op.f(_NAME), "mapping", type_="check")
    op.create_check_constraint(op.f(_NAME), "mapping", f"transform_type IN ({_OLD})")
