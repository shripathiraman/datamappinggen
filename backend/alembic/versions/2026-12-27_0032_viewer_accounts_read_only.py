"""A Viewer account is only a Viewer of its projects (BUG-232)

Before this, an account with the role Viewer could be stored as Editor or Owner of a project.
It couldn't use that role, but would have got it the day an admin made the account an Editor.

Revision ID: f4a8c2d91b57
Revises: d7e5a1b90c42
Create Date: 2026-12-27 20:00:00+00:00
"""

from collections.abc import Sequence

from alembic import op

revision: str = "f4a8c2d91b57"
down_revision: str | None = "d7e5a1b90c42"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "UPDATE project_member m SET role = 'viewer' FROM app_user u "
        "WHERE u.id = m.user_id AND u.role = 'viewer' AND m.role <> 'viewer'"
    )


def downgrade() -> None:
    """Nothing to undo: the old roles had no effect, and aren't kept."""
