import uuid

from sqlalchemy import ColumnElement, func, literal, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.access.service import use_in_project
from src.audit import load_audit_info
from src.catalogue.exceptions import BLOCKER_LIMIT
from src.catalogue.models import Dataset, Field, System
from src.mappings.constants import MAX_RULE_LENGTH, TransformType
from src.mappings.models import Mapping
from src.mappings.queries import mapping_refs
from src.projects.models import Project
from src.projects.schemas import NodeDataset
from src.projects.service import get_project
from src.rules.exceptions import InvalidRule, RuleInUse, RuleNameTaken, RuleNotFound
from src.rules.models import LOOKUP_FIELDS, MappingRule
from src.rules.schemas import LookupOut, LookupSpec, RuleCreate, RuleOut, RuleUpdate


async def to_out(db: AsyncSession, rules: list[MappingRule]) -> list[RuleOut]:
    audits = await load_audit_info(db, rules)
    rows = await db.execute(
        select(Mapping.rule_id, func.count())
        .where(Mapping.rule_id.in_([r.id for r in rules]))
        .group_by(Mapping.rule_id)
    )
    counts = {rule_id: n for rule_id, n in rows.all()}
    dataset_rows = await db.execute(
        select(Dataset.id, Dataset.name, Dataset.kind, Dataset.system_id, System.name)
        .join(System, System.id == Dataset.system_id)
        .where(Dataset.id.in_({r.reference_dataset_id for r in rules}))
    )
    datasets = {
        i: NodeDataset(id=i, name=name, kind=kind, system_id=sid, system_name=system)
        for i, name, kind, sid, system in dataset_rows.all()
    }
    return [
        RuleOut(
            id=r.id,
            project_id=r.project_id,
            name=r.name,
            transform_type=r.transform_type,  # type: ignore[arg-type]
            rule=r.rule,
            lookup=LookupOut(
                **LookupSpec.model_validate(r).model_dump(),
                reference_dataset=datasets[r.reference_dataset_id],
            )
            if r.reference_dataset_id
            else None,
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


async def _lookup_text(db: AsyncSession, spec: LookupSpec) -> str:
    """US-1702: the text of a lookup, e.g. ``Ref.Countries by iso2 → name, else Unknown``. The
    names stay locked until the commit, so a rename can't miss a lookup that is being saved."""
    rows = await db.execute(
        select(Field.id, Field.path, Dataset.name, System.name)
        .join(Dataset, Dataset.id == Field.dataset_id)
        .join(System, System.id == Dataset.system_id)
        .where(
            Dataset.id == spec.reference_dataset_id,
            Field.id.in_([spec.match_key_field_id, spec.return_field_id]),
        )
        .with_for_update(read=True)
    )
    found = {fid: (path, f"{system}.{dataset}") for fid, path, dataset, system in rows.all()}
    if {spec.match_key_field_id, spec.return_field_id} - found.keys():
        raise InvalidRule("The match key and return field must be fields of the reference dataset.")
    key, dataset = found[spec.match_key_field_id]
    text = f"{dataset} by {key} → {found[spec.return_field_id][0]}"
    if spec.default_value:
        text = f"{text}, else {spec.default_value}"
    if len(text) > MAX_RULE_LENGTH:
        raise InvalidRule(
            f"A lookup's text can't be longer than {MAX_RULE_LENGTH:,} characters. "
            "Its field paths are too long."
        )
    return text


async def _values(
    db: AsyncSession, project_id: uuid.UUID, data: RuleCreate | RuleUpdate
) -> dict[str, object]:
    """The columns to set: what was sent, with a lookup as its columns and its text."""
    values = data.model_dump(exclude_none=True, exclude={"lookup"})
    if data.lookup:
        await use_in_project(db, project_id, [data.lookup.reference_dataset_id])
        values |= data.lookup.model_dump() | {"rule": await _lookup_text(db, data.lookup)}
    return values


async def create_rule(db: AsyncSession, project_id: uuid.UUID, data: RuleCreate) -> MappingRule:
    await get_project(db, project_id)
    rule = MappingRule(project_id=project_id, **await _values(db, project_id, data))
    db.add(rule)
    await _flush(db)
    await db.commit()
    await db.refresh(rule)
    return rule


async def _locked_mappings(db: AsyncSession, rule_id: uuid.UUID) -> list[Mapping]:
    stmt = select(Mapping).where(Mapping.rule_id == rule_id).order_by(Mapping.id)
    return list(await db.scalars(stmt.with_for_update()))


async def _locked(db: AsyncSession, rule_id: uuid.UUID) -> tuple[MappingRule, list[Mapping]]:
    """The rule and the mappings that use it, all locked until the commit: a save that links
    the rule waits for the rule, one that changes or detaches a linked row for that row."""
    rule = await db.scalar(select(MappingRule).where(MappingRule.id == rule_id).with_for_update())
    if rule is None:
        raise RuleNotFound()
    return rule, await _locked_mappings(db, rule_id)


async def _in_use(db: AsyncSession, rule_id: uuid.UUID, count: int, advice: str) -> RuleInUse:
    refs = await mapping_refs(db, Mapping.rule_id == rule_id, limit=BLOCKER_LIMIT)
    await db.rollback()
    return RuleInUse(count, refs, advice)


async def update_rule(
    db: AsyncSession, rule_id: uuid.UUID, data: RuleUpdate, *, confirm: int | None
) -> MappingRule:
    rule, mappings = await _locked(db, rule_id)
    if (data.rule if rule.transform_type == TransformType.LOOKUP else data.lookup) is not None:
        raise InvalidRule("Only a lookup has a reference dataset, and its text is written for it.")
    if mappings and confirm != len(mappings):
        advice = "Saving changes all of them. Confirm to go ahead."
        raise await _in_use(db, rule_id, len(mappings), advice)
    for key, value in (await _values(db, rule.project_id, data)).items():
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


async def lock_lookups(
    db: AsyncSession, where: ColumnElement[bool]
) -> list[tuple[MappingRule, list[Mapping]]]:
    """The lookups on the datasets that match ``where``, and the mappings that use them. A
    rename takes these locks before it writes the name, in the order that saving a rule or a
    mapping does, so they wait for each other instead of deadlocking."""
    rules = await db.scalars(
        select(MappingRule)
        .join(Dataset, Dataset.id == MappingRule.reference_dataset_id)
        .where(where)
        .order_by(MappingRule.id)
        .with_for_update(of=MappingRule)
    )
    return [(rule, await _locked_mappings(db, rule.id)) for rule in rules.all()]


async def rewrite_lookups(db: AsyncSession, where: ColumnElement[bool]) -> None:
    """US-1702: after a rename in the datasets that match ``where``, writes the new names to the
    lookups that read them and to the mappings that use those. The caller commits."""
    await db.flush()
    for rule, mappings in await lock_lookups(db, where):  # again: one may have been added
        text = await _lookup_text(db, LookupSpec.model_validate(rule))
        if text != rule.rule:
            rule.rule = text
            for mapping in mappings:
                mapping.rule = text


async def lookups_reading(db: AsyncSession, field_id: uuid.UUID) -> list[tuple[uuid.UUID, str]]:
    """The lookups of any project that read the field, as (id, "project > rule")."""
    rows = await db.execute(
        select(MappingRule.id, Project.name, MappingRule.name)
        .join(Project, Project.id == MappingRule.project_id)
        .where(literal(field_id).in_(LOOKUP_FIELDS))
        .order_by(func.lower(Project.name), func.lower(MappingRule.name))
    )
    return [(rule_id, f"{project} \u203a {name}") for rule_id, project, name in rows.all()]
