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
from src.mappings.constants import TransformType
from src.mappings.exceptions import InvalidMapping, NotAdjacent
from src.mappings.models import Mapping, MappingSource
from src.mappings.schemas import HopField, HopOut, HopSave, MappingOut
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


async def _mapping_outs(db: AsyncSession, mappings: list[Mapping]) -> list[MappingOut]:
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
    return [
        MappingOut(
            id=m.id,
            target_field_id=m.target_field_id,
            source_field_ids=sources.get(m.id, []),
            transform_type=m.transform_type,  # type: ignore[arg-type]
            rule=m.rule,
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
    return HopOut(
        flow_id=flow_id,
        source_node=nodes[source.id],
        target_node=nodes[target.id],
        source_fields=await _fields(db, source.dataset_id),
        target_fields=await _fields(db, target.dataset_id),
        mappings=await _mapping_outs(db, await _hop_mappings(db, source, target)),
    )


async def _field_ids(db: AsyncSession, dataset_id: uuid.UUID) -> set[uuid.UUID]:
    return set(await db.scalars(select(Field.id).where(Field.dataset_id == dataset_id)))


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'s' if n != 1 else ''}"


async def save_hop(
    db: AsyncSession,
    flow_id: uuid.UUID,
    source_id: uuid.UUID,
    target_id: uuid.UUID,
    data: HopSave,
) -> None:
    """Sets the source fields of the given target rows in one transaction (a grid edit or a
    pasted column). An empty source list removes the row's mapping, except a ``constant``
    one, which has no sources by design (US-402)."""
    source, target = await _hop_nodes(db, flow_id, source_id, target_id, lock=True)
    source_ds, target_ds = source.dataset_id, target.dataset_id
    if source_ds is None or target_ds is None:
        unlinked = source if source_ds is None else target
        raise InvalidMapping(f"Link a dataset to node {unlinked.position} before mapping.")

    targets = [r.target_field_id for r in data.rows]
    if len(set(targets)) != len(targets):
        raise InvalidMapping("Each target field can appear only once in one save.")
    if stray := set(targets) - await _field_ids(db, target_ds):
        raise InvalidMapping(
            f"{_plural(len(stray), 'target field')} not in node {target.position}'s dataset."
        )
    rows = {r.target_field_id: list(dict.fromkeys(r.source_field_ids)) for r in data.rows}
    picked = {f for ids in rows.values() for f in ids}
    if stray := picked - await _field_ids(db, source_ds):
        raise InvalidMapping(
            f"{_plural(len(stray), 'source field')} not in node {source.position}'s dataset."
        )

    existing = {m.target_field_id: m for m in await _hop_mappings(db, source, target)}
    touched = [existing[t].id for t in rows if t in existing]
    if touched:
        await db.execute(delete(MappingSource).where(MappingSource.mapping_id.in_(touched)))
    kept: list[tuple[Mapping, list[uuid.UUID]]] = []
    for target_field_id, source_ids in rows.items():
        mapping = existing.get(target_field_id)
        if not source_ids and (
            mapping is None or mapping.transform_type != TransformType.CONSTANT.value
        ):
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
