"""add in_progress and deferred question statuses

Revision ID: a4c2e7f19b03
Revises: f3b8d0e6a172
Create Date: 2026-12-21 20:20:00+00:00

Both are unresolved: like open, they block completeness and count as open questions.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "a4c2e7f19b03"
down_revision: str | None = "f3b8d0e6a172"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_NEW = "status IN ('open', 'in_progress', 'deferred', 'answered', 'closed', 'wont_fix')"
_OLD = "status IN ('open', 'answered', 'closed', 'wont_fix')"


def upgrade() -> None:
    op.drop_constraint(op.f("question_question_status_check"), "question", type_="check")
    op.create_check_constraint("question_status", "question", _NEW)


def downgrade() -> None:
    # The old set has no place for the new statuses: they go back to open (still unresolved).
    op.execute("UPDATE question SET status = 'open' WHERE status IN ('in_progress', 'deferred')")
    op.drop_constraint(op.f("question_question_status_check"), "question", type_="check")
    op.create_check_constraint("question_status", "question", _OLD)
