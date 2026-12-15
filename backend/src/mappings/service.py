"""US-401: the mapping grid of one hop (node N → node N+1).

Every write locks the flow row first, like node changes (US-303), so a node move can't end
the adjacency between the check here and the commit. Mappings only ever hold fields of their
two nodes' datasets; relinking a node deletes its hops' mappings (US-303), which keeps the
catalogue guards (``flows_using_dataset``/``system``) exact.
"""

import uuid
from itertools import groupby

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from src.audit import load_audit_info
from src.catalogue.models import Field
from src.mappings.constants import NEEDS_RULE, NEEDS_SOURCE, NO_SOURCE, TransformType
from src.mappings.exceptions import InvalidMapping, NotAdjacent
from src.mappings.fit import FieldType, mapping_warnings, read_type
from src.mappings.models import Mapping, MappingSource
from src.mappings.schemas import (
    HopField,
    HopOut,
    HopSave,
    MappingOut,
    MappingRow,
    MappingWarning,
)
from src.projects.exceptions import FlowNotFound, NodeNotFound
from src.projects.models import Flow, FlowNode
from src.projects.nodes import node_outs


async def _hop_nodes(
    db: AsyncSession,
    flow_id: uuid.UUID,
    source_id: uuid.UUID,
    target_id: uuid.UUID,
    *,
    lock: bool = False,
) -> tuple[FlowNode, FlowNode]:
    stmt = select(Flow.id).where(Flow.id == flow_id)
    if await db.scalar(stmt.with_for_update() if lock else stmt) is None:
        raise FlowNotFound()
    found = {
        n.id: n
        for n in await db.scalars(
            select(FlowNode).where(
                FlowNode.flow_id == flow_id, FlowNode.id.in_([source_id, target_id])
            )
        )
    }
    source, target = found.get(source_id), found.get(target_id)
    if source is None or target is None:
        raise NodeNotFound()
    if target.position != source.position + 1:  # AC3
        raise NotAdjacent()
    return source, target


async def _fields(db: AsyncSession, dataset_id: uuid.UUID | None) -> list[HopField]:
    if dataset_id is None:
        return []
    # Same order as the catalogue: as entered or imported.
    rows = await db.scalars(
        select(Field).where(Field.dataset_id == dataset_id).order_by(Field.created_at, Field.path)
    )
    return [HopField.model_validate(f, from_attributes=True) for f in rows]


def _field_type(f: HopField) -> FieldType:
    return read_type(f.data_type, f.length, f.precision, f.scale)


async def _mapping_outs(
    db: AsyncSession,
    mappings: list[Mapping],
    source_fields: list[HopField],
    target_fields: list[HopField],
) -> list[MappingOut]:
    sources: dict[uuid.UUID, list[uuid.UUID]] = {}
    if mappings:
        rows = await db.execute(
            select(MappingSource.mapping_id, MappingSource.field_id)
            .where(MappingSource.mapping_id.in_([m.id for m in mappings]))
            .order_by(MappingSource.mapping_id, MappingSource.position)
        )
        for mid, group in groupby(rows.all(), key=lambda r: r[0]):
            sources[mid] = [r[1] for r in group]
    audits = await load_audit_info(db, mappings)
    source_types = {f.id: _field_type(f) for f in source_fields}
    target_types = {f.id: _field_type(f) for f in target_fields}

    def warnings(m: Mapping) -> list[MappingWarning]:
        target = target_types.get(m.target_field_id)
        if target is None:
            return []
        picked = [(f, source_types[f]) for f in sources.get(m.id, []) if f in source_types]
        return [
            MappingWarning(kind=w.kind, message=w.message, source_field_id=w.source_field_id)
            for w in mapping_warnings(TransformType(m.transform_type), target, picked)
        ]

    return [
        MappingOut(
            id=m.id,
            target_field_id=m.target_field_id,
            source_field_ids=sources.get(m.id, []),
            transform_type=m.transform_type,  # type: ignore[arg-type]
            rule=m.rule,
            warnings=warnings(m),
            audit=audits[id(m)],
        )
        for m in mappings
    ]


async def _hop_mappings(db: AsyncSession, source: FlowNode, target: FlowNode) -> list[Mapping]:
    return list(
        await db.scalars(
            select(Mapping).where(
                Mapping.source_node_id == source.id, Mapping.target_node_id == target.id
            )
        )
    )


async def get_hop(
    db: AsyncSession, flow_id: uuid.UUID, source_id: uuid.UUID, target_id: uuid.UUID
) -> HopOut:
    source, target = await _hop_nodes(db, flow_id, source_id, target_id)
    nodes = {n.id: n for n in await node_outs(db, flow_id)}
    source_fields = await _fields(db, source.dataset_id)
    target_fields = await _fields(db, target.dataset_id)
    mappings = await _hop_mappings(db, source, target)
    return HopOut(
        flow_id=flow_id,
        source_node=nodes[source.id],
        target_node=nodes[target.id],
        source_fields=source_fields,
        target_fields=target_fields,
        mappings=await _mapping_outs(db, mappings, source_fields, target_fields),
    )


async def _field_paths(db: AsyncSession, dataset_id: uuid.UUID) -> dict[uuid.UUID, str]:
    rows = await db.execute(select(Field.id, Field.path).where(Field.dataset_id == dataset_id))
    return {fid: path for fid, path in rows.all()}


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'s' if n != 1 else ''}"


def rule_problem(transform_type: TransformType, rule: str | None, source_count: int) -> str | None:
    """US-402: why a mapping of this type, rule and number of sources can't be saved, or None.
    ``direct`` with no sources isn't a problem: it means "not mapped" and removes the row."""
    if transform_type == TransformType.DIRECT and source_count > 1:
        return (
            f"a direct mapping takes one source field, not {source_count}: use concat or expression"
        )
    if transform_type == TransformType.NOT_NEEDED:  # US-403
        if source_count:
            return "a field marked not needed takes no source fields"
        return None if rule else "a field marked not needed needs a reason"
    if transform_type in NO_SOURCE and source_count:
        return f"a {transform_type} mapping takes no source fields"
    article = "an" if transform_type == TransformType.EXPRESSION else "a"
    if transform_type in NEEDS_SOURCE and not source_count:
        return f"a {transform_type} mapping needs at least one source field"
    if transform_type in NEEDS_RULE and not rule:
        return f"{article} {transform_type} mapping needs a rule"
    return None


def _resolve(row: MappingRow, mapping: Mapping | None) -> tuple[TransformType, str | None]:
    """The type and rule a row ends up with: what it sends, else what the mapping had."""
    rule = row.rule if "rule" in row.model_fields_set else (mapping.rule if mapping else None)
    if row.transform_type is not None:
        transform_type = row.transform_type
    elif mapping is not None:
        transform_type = TransformType(mapping.transform_type)
        # Same as the grid: with no type sent, emptying a concat/lookup's sources unmaps it,
        # and sources sent for a "not needed" row map it after all (direct, reason dropped).
        if not row.source_field_ids and transform_type in (
            TransformType.CONCAT,
            TransformType.LOOKUP,
        ):
            transform_type, rule = TransformType.DIRECT, None
        elif row.source_field_ids and transform_type == TransformType.NOT_NEEDED:
            transform_type, rule = TransformType.DIRECT, None
    else:
        transform_type = TransformType.DIRECT
    return transform_type, (rule.strip() or None) if rule else None


async def save_hop(
    db: AsyncSession,
    flow_id: uuid.UUID,
    source_id: uuid.UUID,
    target_id: uuid.UUID,
    data: HopSave,
) -> None:
    """Sets the sources, type and rule of the given target rows in one transaction (a grid
    edit or a pasted column). A ``direct`` row with no sources is "not mapped": its mapping
    goes. Every other row must pass ``rule_problem`` (US-402), or nothing is saved."""
    source, target = await _hop_nodes(db, flow_id, source_id, target_id, lock=True)
    source_ds, target_ds = source.dataset_id, target.dataset_id
    if source_ds is None or target_ds is None:
        unlinked = source if source_ds is None else target
        raise InvalidMapping(f"Link a dataset to node {unlinked.position} before mapping.")

    targets = [r.target_field_id for r in data.rows]
    if len(set(targets)) != len(targets):
        raise InvalidMapping("Each target field can appear only once in one save.")
    target_paths = await _field_paths(db, target_ds)
    if stray := set(targets) - target_paths.keys():
        raise InvalidMapping(
            f"{_plural(len(stray), 'target field')} not in node {target.position}'s dataset."
        )
    rows = {r.target_field_id: list(dict.fromkeys(r.source_field_ids)) for r in data.rows}
    picked = {f for ids in rows.values() for f in ids}
    if stray := picked - (await _field_paths(db, source_ds)).keys():
        raise InvalidMapping(
            f"{_plural(len(stray), 'source field')} not in node {source.position}'s dataset."
        )

    existing = {m.target_field_id: m for m in await _hop_mappings(db, source, target)}
    resolved = {r.target_field_id: _resolve(r, existing.get(r.target_field_id)) for r in data.rows}
    problems = [
        f"{target_paths[t]}: {problem}"
        for t, (kind, rule) in resolved.items()
        if (problem := rule_problem(kind, rule, len(rows[t])))
    ]
    if problems:
        more = f" (and {_plural(len(problems) - 1, 'more row')})" if len(problems) > 1 else ""
        raise InvalidMapping(f"{problems[0]}{more}.")

    touched = [existing[t].id for t in rows if t in existing]
    if touched:
        await db.execute(delete(MappingSource).where(MappingSource.mapping_id.in_(touched)))
    kept: list[tuple[Mapping, list[uuid.UUID]]] = []
    for target_field_id, source_ids in rows.items():
        mapping = existing.get(target_field_id)
        transform_type, rule = resolved[target_field_id]
        if not source_ids and transform_type == TransformType.DIRECT:
            if mapping is not None:
                await db.delete(mapping)
            continue
        if mapping is None:
            mapping = Mapping(
                id=uuid.uuid4(),
                flow_id=flow_id,
                source_node_id=source.id,
                target_node_id=target.id,
                target_field_id=target_field_id,
            )
            db.add(mapping)
        else:
            flag_modified(mapping, "transform_type")  # new sources = an edit: restamp it
        mapping.transform_type = transform_type.value
        mapping.rule = rule
        kept.append((mapping, source_ids))
    try:
        await db.flush()  # mappings first: sources reference them
        db.add_all(
            MappingSource(mapping_id=m.id, position=i, field_id=f)
            for m, source_ids in kept
            for i, f in enumerate(source_ids, start=1)
        )
        await db.commit()
    except IntegrityError as e:  # a field was deleted since the checks above
        await db.rollback()
        raise InvalidMapping(
            "A field changed while saving. Reload the mappings and try again."
        ) from e
