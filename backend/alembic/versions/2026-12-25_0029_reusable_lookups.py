"""mapping_rule: reusable lookups on a catalogue dataset (US-1702)

Revision ID: a1c8e3f76b59
Revises: f9b7d2e65a48
Create Date: 2026-12-25 07:30:00+00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "a1c8e3f76b59"
down_revision: str | None = "f9b7d2e65a48"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

COLUMNS = {
    "reference_dataset_id": "dataset",
    "match_key_field_id": "field",
    "return_field_id": "field",
}


def upgrade() -> None:
    for column, table in COLUMNS.items():
        op.add_column("mapping_rule", sa.Column(column, sa.Uuid(), nullable=True))
        op.create_foreign_key(
            f"mapping_rule_{column}_fkey",
            "mapping_rule",
            table,
            [column],
            ["id"],
            ondelete="RESTRICT",
        )
        op.create_index(f"mapping_rule_{column}_idx", "mapping_rule", [column])
    op.add_column("mapping_rule", sa.Column("default_value", sa.Text(), nullable=True))
    op.drop_constraint("transform_type", "mapping_rule", type_="check")
    op.create_check_constraint(
        "transform_type",
        "mapping_rule",
        "transform_type IN ('concat', 'constant', 'expression', 'lookup')",
    )
    op.create_check_constraint(
        "lookup",
        "mapping_rule",
        "num_nonnulls(reference_dataset_id, match_key_field_id, return_field_id)"
        " = CASE WHEN transform_type = 'lookup' THEN 3 ELSE 0 END",
    )


def downgrade() -> None:
    """A lookup has no older form: its mappings keep the text and lose the link."""
    op.execute(
        "UPDATE mapping SET rule_id = NULL WHERE rule_id IN"
        " (SELECT id FROM mapping_rule WHERE transform_type = 'lookup')"
    )
    op.execute("DELETE FROM mapping_rule WHERE transform_type = 'lookup'")
    op.execute("SET CONSTRAINTS ALL IMMEDIATE")  # pending checks would block the ALTERs
    op.drop_constraint("lookup", "mapping_rule", type_="check")
    op.drop_constraint("transform_type", "mapping_rule", type_="check")
    op.create_check_constraint(
        "transform_type", "mapping_rule", "transform_type IN ('concat', 'constant', 'expression')"
    )
    op.drop_column("mapping_rule", "default_value")
    for column in COLUMNS:
        op.drop_column("mapping_rule", column)
