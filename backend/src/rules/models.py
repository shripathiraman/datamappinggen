"""Reusable transformation rules (US-1701): a named concat, constant, expression or lookup that
the mappings of one project share.

A mapping links to the rule (``mapping.rule_id``) and keeps a copy of its type and text, so
everything that reads ``mapping.rule`` (search, lineage, impact, exports) works unchanged.
Editing a rule writes the new text to every linked mapping in the same transaction.

A lookup (US-1702) also names the catalogue dataset and fields it reads. Its text is written from
them, and again when one of them is renamed.
"""

import uuid

from sqlalchemy import CheckConstraint, ForeignKey, Index, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from src.audit import AuditMixin
from src.database import Base


class MappingRule(AuditMixin, Base):
    __tablename__ = "mapping_rule"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("project.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(128))
    transform_type: Mapped[str] = mapped_column(String(16))
    rule: Mapped[str] = mapped_column(Text)
    # US-1702, lookups only. RESTRICT: the catalogue can't delete what a lookup reads.
    reference_dataset_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("dataset.id", ondelete="RESTRICT")
    )
    match_key_field_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("field.id", ondelete="RESTRICT")
    )
    return_field_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("field.id", ondelete="RESTRICT")
    )
    default_value: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        Index("mapping_rule_project_name_lower_key", project_id, func.lower(name), unique=True),
        Index("mapping_rule_reference_dataset_id_idx", reference_dataset_id),
        Index("mapping_rule_match_key_field_id_idx", match_key_field_id),
        Index("mapping_rule_return_field_id_idx", return_field_id),
        CheckConstraint(
            "transform_type IN ('concat', 'constant', 'expression', 'lookup')",
            name="transform_type",
        ),
        CheckConstraint(
            "num_nonnulls(reference_dataset_id, match_key_field_id, return_field_id)"
            " = CASE WHEN transform_type = 'lookup' THEN 3 ELSE 0 END",
            name="lookup",
        ),
    )


# The catalogue fields a lookup reads.
LOOKUP_FIELDS = (MappingRule.match_key_field_id, MappingRule.return_field_id)
