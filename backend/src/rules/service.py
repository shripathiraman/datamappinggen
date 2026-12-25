import uuid

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import load_audit_info
from src.catalogue.exceptions import BLOCKER_LIMIT
from src.mappings.models import Mapping
from src.mappings.queries import mapping_refs
from src.projects.service import get_project
from src.rules.exceptions import RuleInUse, RuleNameTaken, RuleNotFound
from src.rules.models import MappingRule
from src.rules.schemas import RuleCreate, RuleOut, RuleUpdate


async def to_out(db: AsyncSession, rules: list[MappingRule]) -> list[RuleOut]:
    audits = await load_audit_info(db, rules)
    rows = await db.execute(
        select(Mapping.rule_id, func.count())
        .where(Mapping.rule_id.in_([r.id for r in rules]))
        .group_by(Mapping.rule_id)
    )
    counts = {rule_id: n for rule_id, n in rows.all()}
    return [
        RuleOut(
            id=r.id,
            project_id=r.project_id,
            name=r.name,
            transform_type=r.transform_type,  # type: ignore[arg-type]
            rule=r.rule,
            mapping_count=counts.get(r.id, 0),
            audit=audits[id(r)],
        )
        for r in rules
    ]


async def list_rules(db: AsyncSession, project_id: uuid.UUID) -> list[MappingRule]:
    await get_project(db, project_id)
    return list(
        await db.scalars(
            select(MappingRule)
            .where(MappingRule.project_id == project_id)
            .order_by(func.lower(MappingRule.name))
        )
    )


async def _flush(db: AsyncSession) -> None:
    try:
        await db.flush()
    except IntegrityError as e:  # the unique (project, name) index
        await db.rollback()
        raise RuleNameTaken() from e


async def create_rule(db: AsyncSession, project_id: uuid.UUID, data: RuleCreate) -> MappingRule:
    await get_project(db, project_id)
    rule = MappingRule(project_id=project_id, **data.model_dump())
    db.add(rule)
    await _flush(db)
    await db.commit()
    await db.refresh(rule)
    return rule


async def _locked(db: AsyncSession, rule_id: uuid.UUID) -> tuple[MappingRule, list[Mapping]]:
    """The rule and the mappings that use it, all locked until the commit: a save that links
    the rule waits for the rule, one that changes or detaches a linked row for that row."""
    rule = await db.scalar(select(MappingRule).where(MappingRule.id == rule_id).with_for_update())
    if rule is None:
        raise RuleNotFound()
    mappings = await db.scalars(
        select(Mapping).where(Mapping.rule_id == rule_id).order_by(Mapping.id).with_for_update()
    )
    return rule, list(mappings)


async def _in_use(db: AsyncSession, rule_id: uuid.UUID, count: int, advice: str) -> RuleInUse:
    refs = await mapping_refs(db, Mapping.rule_id == rule_id, limit=BLOCKER_LIMIT)
    await db.rollback()
    return RuleInUse(count, refs, advice)


async def update_rule(
    db: AsyncSession, rule_id: uuid.UUID, data: RuleUpdate, *, confirm: int | None
) -> MappingRule:
    rule, mappings = await _locked(db, rule_id)
    if mappings and confirm != len(mappings):
        advice = "Saving changes all of them. Confirm to go ahead."
        raise await _in_use(db, rule_id, len(mappings), advice)
    for key, value in data.model_dump(exclude_none=True).items():
        setattr(rule, key, value)
    for mapping in mappings:
        mapping.rule = rule.rule
    await _flush(db)
    await db.commit()
    await db.refresh(rule)
    return rule


async def delete_rule(db: AsyncSession, rule_id: uuid.UUID) -> None:
    rule, mappings = await _locked(db, rule_id)
    if mappings:
        raise await _in_use(db, rule_id, len(mappings), "Detach it from them first.")
    await db.delete(rule)
    await db.commit()
