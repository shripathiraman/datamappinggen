"""Reusable transformation rules (US-1701): a named concat, constant or expression that the
mappings of one project share.

A mapping links to the rule (``mapping.rule_id``) and keeps a copy of its type and text, so
everything that reads ``mapping.rule`` (search, lineage, impact, exports) works unchanged.
Editing a rule writes the new text to every linked mapping in the same transaction.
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

    __table_args__ = (
        Index("mapping_rule_project_name_lower_key", project_id, func.lower(name), unique=True),
        CheckConstraint(
            "transform_type IN ('concat', 'constant', 'expression')", name="transform_type"
        ),
    )
