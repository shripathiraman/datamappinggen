import uuid
from collections import defaultdict
from collections.abc import Collection, Iterable
from dataclasses import dataclass, replace
from typing import Any

from sqlalchemy import ARRAY, RowMapping, Select, Uuid, any_, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.catalogue.exceptions import DatasetNotFound, FieldNotFound
from src.catalogue.models import Dataset, Field, System
from src.catalogue.schemas import FlowRef, NodeRef
from src.catalogue.service import field_and_descendant_ids
from src.lineage.schemas import (
    DatasetLineageOut,
    FieldLineageOut,
    LineageDataset,
    LineageDatasetRef,
    LineageFieldRef,
    LineageHop,
    LineageHopEdge,
    LineagePicture,
)
from src.mappings.constants import TransformType
from src.mappings.models import Mapping, MappingSource
from src.mappings.queries import Pair, field_counts, hop_counts
from src.projects.flows import completeness
from src.projects.models import Flow, FlowNode, Project

MAX_LINEAGE_HOPS = 50
MAX_STEPS = 2_000


@dataclass(frozen=True)
class RawEdge:
    hop: int
    mapping_id: uuid.UUID
    flow_id: uuid.UUID
    flow_name: str
    project_id: uuid.UUID
    project_name: str
    source_node_id: uuid.UUID
    source_node_name: str
    target_node_id: uuid.UUID
    target_node_name: str
    source_field_id: uuid.UUID
    target_field_id: uuid.UUID
    transform_type: str
    rule: str | None
    is_cycle: bool


async def load_fields(
    db: AsyncSession, field_ids: set[uuid.UUID]
) -> dict[uuid.UUID, LineageFieldRef]:
    if not field_ids:
        return {}
    rows = (
        await db.execute(
            select(
                Field.id,
                Field.name,
                Field.path,
                Field.business_name,
                Field.data_type,
                Field.nullable,
                Field.is_key,
                Field.sensitive,
                Field.missing_in_source,
                Dataset.id.label("dataset_id"),
                Dataset.name.label("dataset_name"),
                Dataset.kind.label("dataset_kind"),
                System.id.label("system_id"),
                System.name.label("system_name"),
            )
            .join(Dataset, Dataset.id == Field.dataset_id)
            .join(System, System.id == Dataset.system_id)
            .where(Field.id.in_(field_ids))
        )
    ).mappings()
    return {r["id"]: LineageFieldRef.model_validate(r) for r in rows}


def _node_display_name(node_type: str, label: str | None, dataset_name: str | None) -> str:
    return label or dataset_name or node_type.upper()


def mark_cycles(edges: list[RawEdge], direction: str) -> list[RawEdge]:
    """Keep ``is_cycle`` only on edges that lead back to where they came from.

    A field reached by a second route is visited too, but it is not a cycle.
    """
    steps = [
        (e.source_field_id, e.target_field_id)
        if direction == "downstream"
        else (e.target_field_id, e.source_field_id)
        for e in edges
    ]
    next_ids: dict[uuid.UUID, set[uuid.UUID]] = defaultdict(set)
    for from_id, to_id in steps:
        next_ids[from_id].add(to_id)

    reach: dict[uuid.UUID, set[uuid.UUID]] = {}
    for edge, (_, to_id) in zip(edges, steps, strict=True):
        if edge.is_cycle and to_id not in reach:
            seen, stack = {to_id}, [to_id]
            while stack:
                new = next_ids.get(stack.pop(), set()) - seen
                seen |= new
                stack.extend(new)
            reach[to_id] = seen
    return [
        replace(e, is_cycle=e.is_cycle and from_id in reach[to_id])
        for e, (from_id, to_id) in zip(edges, steps, strict=True)
    ]


def step_select() -> Select[Any]:
    """One row per (mapping, source field), with the names a lineage step shows."""
    src_node = aliased(FlowNode)
    tgt_node = aliased(FlowNode)
    src_ds = aliased(Dataset)
    tgt_ds = aliased(Dataset)
    return (
        select(
            Mapping.id.label("mapping_id"),
            Mapping.flow_id,
            Flow.name.label("flow_name"),
            Project.id.label("project_id"),
            Project.name.label("project_name"),
            src_node.id.label("source_node_id"),
            src_node.node_type.label("source_node_type"),
            src_node.label.label("source_node_label"),
            src_ds.name.label("source_dataset_name"),
            tgt_node.id.label("target_node_id"),
            tgt_node.node_type.label("target_node_type"),
            tgt_node.label.label("target_node_label"),
            tgt_ds.name.label("target_dataset_name"),
            MappingSource.field_id.label("source_field_id"),
            Mapping.target_field_id.label("target_field_id"),
            Mapping.transform_type,
            Mapping.rule,
        )
        .join(MappingSource, MappingSource.mapping_id == Mapping.id)
        .join(Flow, Flow.id == Mapping.flow_id)
        .join(Project, Project.id == Flow.project_id)
        .join(src_node, src_node.id == Mapping.source_node_id)
        .outerjoin(src_ds, src_ds.id == src_node.dataset_id)
        .join(tgt_node, tgt_node.id == Mapping.target_node_id)
        .outerjoin(tgt_ds, tgt_ds.id == tgt_node.dataset_id)
    )


def raw_edge(r: RowMapping, *, hop: int, is_cycle: bool) -> RawEdge:
    return RawEdge(
        hop=hop,
        mapping_id=r["mapping_id"],
        flow_id=r["flow_id"],
        flow_name=r["flow_name"],
        project_id=r["project_id"],
        project_name=r["project_name"],
        source_node_id=r["source_node_id"],
        source_node_name=_node_display_name(
            r["source_node_type"], r["source_node_label"], r["source_dataset_name"]
        ),
        target_node_id=r["target_node_id"],
        target_node_name=_node_display_name(
            r["target_node_type"], r["target_node_label"], r["target_dataset_name"]
        ),
        source_field_id=r["source_field_id"],
        target_field_id=r["target_field_id"],
        transform_type=r["transform_type"],
        rule=r["rule"],
        is_cycle=is_cycle,
    )


async def _traverse(
    db: AsyncSession,
    root_field_ids: set[uuid.UUID],
    *,
    direction: str,
    limit: int | None = None,
    depth: int | None = None,
) -> tuple[list[RawEdge], list[RawEdge]]:
    """Level-by-level BFS upstream or downstream across all flows, nearest hops first.

    Stops at already-visited fields, or after ``limit`` edges. An edge that closes a cycle gets
    ``is_cycle=True``. Also returns the edges just beyond ``depth``.
    """
    visited: set[uuid.UUID] = set(root_field_ids)
    frontier: set[uuid.UUID] = set(root_field_ids)
    edges: list[RawEdge] = []
    seen_edges: set[tuple[uuid.UUID, uuid.UUID, uuid.UUID]] = set()

    # One hop more than asked shows where the lineage goes on.
    for hop in range(1, (depth or MAX_LINEAGE_HOPS) + (2 if depth else 1)):
        if not frontier or len(edges) == limit:
            break

        filter_col = (
            MappingSource.field_id if direction == "downstream" else Mapping.target_field_id
        )
        stmt = (
            step_select()
            # One array parameter: a big dataset has more fields than a query may have parameters.
            .where(filter_col == any_(cast(list(frontier), ARRAY(Uuid))))
            .order_by(Flow.name, Mapping.id, MappingSource.position)
            .limit(None if limit is None else limit - len(edges))
        )

        rows = (await db.execute(stmt)).mappings().all()
        next_frontier: set[uuid.UUID] = set()

        for r in rows:
            edge_key = (r["mapping_id"], r["source_field_id"], r["target_field_id"])
            if edge_key in seen_edges:
                continue
            seen_edges.add(edge_key)

            next_field_id = (
                r["target_field_id"] if direction == "downstream" else r["source_field_id"]
            )
            is_cycle = next_field_id in visited
            if not is_cycle:
                next_frontier.add(next_field_id)

            edges.append(raw_edge(r, hop=hop, is_cycle=is_cycle))

        visited.update(next_frontier)
        frontier = next_frontier

    edges = mark_cycles(edges, direction)
    if depth is None:
        return edges, []
    return [e for e in edges if e.hop <= depth], [e for e in edges if e.hop > depth]


def _more_from(
    upstream: list[RawEdge],
    beyond_up: list[RawEdge],
    downstream: list[RawEdge],
    beyond_down: list[RawEdge],
) -> set[uuid.UUID]:
    """The fields where the depth hides further steps. In a loop, a step beyond the depth on one
    side can be in the picture on the other."""
    shown = {(e.mapping_id, e.source_field_id) for e in (*upstream, *downstream)}
    ends = [(e, e.target_field_id) for e in beyond_up]
    ends += [(e, e.source_field_id) for e in beyond_down]
    return {end for e, end in ends if (e.mapping_id, e.source_field_id) not in shown}


def materialize(
    raw_edges: list[RawEdge], fields: dict[uuid.UUID, LineageFieldRef]
) -> list[LineageHopEdge]:
    return [
        LineageHopEdge(
            hop=e.hop,
            mapping_id=e.mapping_id,
            flow=FlowRef(
                id=e.flow_id,
                name=e.flow_name,
                project_id=e.project_id,
                project_name=e.project_name,
            ),
            source_node=NodeRef(id=e.source_node_id, name=e.source_node_name),
            target_node=NodeRef(id=e.target_node_id, name=e.target_node_name),
            source_field=fields[e.source_field_id],
            target_field=fields[e.target_field_id],
            transform_type=TransformType(e.transform_type),
            rule=e.rule,
            is_cycle=e.is_cycle,
        )
        for e in raw_edges
    ]


def _node_pairs(*sides: list[RawEdge]) -> list[Pair]:
    return [(e.source_node_id, e.target_node_id) for side in sides for e in side]


def flow_select() -> Select[Any]:
    return select(Flow.id, Flow.name, Flow.project_id, Project.name.label("project_name")).join(
        Project, Project.id == Flow.project_id
    )


async def get_picture(
    db: AsyncSession,
    node_pairs: Iterable[Pair],
    dataset_ids: Iterable[uuid.UUID],
    more_ids: Collection[uuid.UUID],
) -> LineagePicture:
    """US-2309: the hops ``node_pairs`` with their progress, and their datasets plus
    ``dataset_ids``, each with every flow that uses it. ``more_ids``: datasets with hidden steps."""
    pairs = list(dict.fromkeys(node_pairs))
    nodes = {
        n.id: n
        for n in await db.scalars(
            select(FlowNode).where(FlowNode.id.in_({i for pair in pairs for i in pair}))
        )
    }
    dataset_ids = {*dataset_ids, *(n.dataset_id for n in nodes.values())}
    used_by: dict[uuid.UUID, list[FlowRef]] = defaultdict(list)
    flow_rows = await db.execute(
        flow_select()
        .add_columns(FlowNode.dataset_id)
        .join(FlowNode, FlowNode.flow_id == Flow.id)
        .where(FlowNode.dataset_id.in_(dataset_ids))
        .distinct()
        .order_by(Project.name, Flow.name, Flow.id)
    )
    for r in flow_rows.mappings():
        used_by[r["dataset_id"]].append(FlowRef.model_validate(r))
    dataset_rows = await db.execute(
        select(
            Dataset.id,
            Dataset.name,
            Dataset.kind,
            Dataset.system_id,
            System.name.label("system_name"),
        )
        .join(System, System.id == Dataset.system_id)
        .where(Dataset.id.in_(dataset_ids))
        .order_by(func.lower(Dataset.name), Dataset.id)
    )
    datasets = [
        LineageDataset(**d, flows=used_by[d["id"]], has_more=d["id"] in more_ids)
        for d in dataset_rows.mappings()
    ]

    names = {d.id: d.name for d in datasets}
    flows = {f.id: f for used in used_by.values() for f in used}
    counts = await hop_counts(db, *{n.flow_id for n in nodes.values()})
    totals = await field_counts(db, {nodes[t].dataset_id for _, t in pairs})

    def node_ref(n: FlowNode) -> NodeRef:
        return NodeRef(id=n.id, name=_node_display_name(n.node_type, n.label, names[n.dataset_id]))

    hops = []
    for s, t in ((nodes[s], nodes[t]) for s, t in pairs):
        mapped, not_needed = counts.get((s.id, t.id), (0, 0))
        total = totals.get(t.dataset_id, 0)
        hops.append(
            LineageHop(
                flow=flows[s.flow_id],
                source_node=node_ref(s),
                target_node=node_ref(t),
                source_dataset_id=s.dataset_id,
                target_dataset_id=t.dataset_id,
                mapped=mapped,
                not_needed=not_needed,
                total=total,
                percent=completeness(mapped + not_needed, total),
            )
        )
    return LineagePicture(datasets=datasets, hops=hops)


async def get_field_lineage(
    db: AsyncSession, field_id: uuid.UUID, *, depth: int | None = None
) -> FieldLineageOut:
    """US-702 / US-705: return upstream and downstream hop-by-hop lineage for ``field_id``
    (aggregating descendant leaf fields when ``field_id`` is a parent object or array)."""
    root_map = await load_fields(db, {field_id})
    if field_id not in root_map:
        raise FieldNotFound()

    root_field = root_map[field_id]
    root_ids = set(
        await field_and_descendant_ids(db, root_field.dataset_id, root_field.path, field_id)
    )

    upstream_raw, beyond_up = await _traverse(db, root_ids, direction="upstream", depth=depth)
    downstream_raw, beyond_down = await _traverse(db, root_ids, direction="downstream", depth=depth)

    needed_ids: set[uuid.UUID] = set()
    for e in (*upstream_raw, *downstream_raw):
        needed_ids.add(e.source_field_id)
        needed_ids.add(e.target_field_id)
    needed_ids.discard(field_id)

    fields_map = {**root_map, **(await load_fields(db, needed_ids))}
    upstream = materialize(upstream_raw, fields_map)
    downstream = materialize(downstream_raw, fields_map)

    picture = await get_picture(
        db,
        _node_pairs(upstream_raw, downstream_raw),
        [root_field.dataset_id],
        {
            fields_map[i].dataset_id
            for i in _more_from(upstream_raw, beyond_up, downstream_raw, beyond_down)
        },
    )
    return FieldLineageOut(
        **dict(picture),
        field=fields_map[field_id],
        upstream=upstream,
        downstream=downstream,
        has_cycles=any(e.is_cycle for e in (*upstream, *downstream)),
    )


async def get_dataset_lineage(
    db: AsyncSession, dataset_id: uuid.UUID, *, depth: int | None = None
) -> DatasetLineageOut:
    """US-2301: the lineage of all fields of a dataset, cut to its nearest steps when it is huge."""
    dataset = (
        (
            await db.execute(
                select(
                    Dataset.id, Dataset.name, Dataset.system_id, System.name.label("system_name")
                )
                .join(System, System.id == Dataset.system_id)
                .where(Dataset.id == dataset_id)
            )
        )
        .mappings()
        .one_or_none()
    )
    if dataset is None:
        raise DatasetNotFound()
    root_ids = set(await db.scalars(select(Field.id).where(Field.dataset_id == dataset_id)))

    # One step more than fits shows that there was more to find.
    limit = MAX_STEPS + 1
    upstream, beyond_up = await _traverse(
        db, root_ids, direction="upstream", limit=limit, depth=depth
    )
    downstream, beyond_down = await _traverse(
        db, root_ids, direction="downstream", limit=limit, depth=depth
    )
    truncated = len(upstream) + len(downstream) > MAX_STEPS
    more = _more_from(upstream, beyond_up, downstream, beyond_down)
    # Each side keeps at least half, so a long upstream can't hide the downstream.
    upstream = upstream[: max(MAX_STEPS // 2, MAX_STEPS - len(downstream))]
    downstream = downstream[: MAX_STEPS - len(upstream)]

    edges = (*upstream, *downstream)
    fields = await load_fields(
        db, {i for e in edges for i in (e.source_field_id, e.target_field_id)}
    )
    # A field that the limit has cut has no card to say it on.
    more_ids = {fields[i].dataset_id for i in more if i in fields}
    picture = await get_picture(db, _node_pairs(upstream, downstream), [dataset_id], more_ids)
    return DatasetLineageOut(
        **dict(picture),
        dataset=LineageDatasetRef.model_validate(dataset),
        upstream=materialize(upstream, fields),
        downstream=materialize(downstream, fields),
        has_cycles=any(e.is_cycle for e in edges),
        truncated=truncated,
    )
