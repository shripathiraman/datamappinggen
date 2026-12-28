"""US-302: flows of a project, created blank or from a scenario template."""

import uuid
from itertools import pairwise, zip_longest

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.exc import StaleDataError

from src.access.service import editable, my_roles, require_editor, use_in_project
from src.audit import load_audit_info
from src.catalogue.constants import DatasetKind
from src.catalogue.exceptions import DatasetNotFound
from src.catalogue.models import Dataset
from src.mappings import queries
from src.mappings.models import Mapping, MappingSource
from src.mappings.schemas import HopSave, MappingRow
from src.mappings.service import write_hop
from src.projects import hop_notes
from src.projects.constants import NODE_TYPE_OF_KIND, SCENARIO_TEMPLATES
from src.projects.edges import edge_outs
from src.projects.exceptions import (
    ConnectionFieldChanged,
    FlowCloneFieldChanged,
    FlowNameTaken,
    FlowNotFound,
    ProjectNotFound,
)
from src.projects.models import Flow, FlowEdge, FlowNode, HopNote, Project
from src.projects.nodes import node_outs
from src.projects.schemas import (
    ConnectionCreate,
    EdgeOut,
    FlowClone,
    FlowCreate,
    FlowOut,
    FlowSummary,
    FlowTemplateOut,
    FlowUpdate,
    HopSummary,
    NodeOut,
)
from src.rules.models import MappingRule


def templates() -> list[FlowTemplateOut]:
    return [
        FlowTemplateOut(scenario=n, name=name, node_types=list(types))
        for n, (name, types) in SCENARIO_TEMPLATES.items()
    ]


async def _summaries(db: AsyncSession, flows: list[Flow]) -> list[FlowSummary]:
    audits = await load_audit_info(db, flows)
    counts: dict[uuid.UUID, int] = {}
    if flows:
        rows = await db.execute(
            select(FlowNode.flow_id, func.count())
            .where(FlowNode.flow_id.in_([f.id for f in flows]))
            .group_by(FlowNode.flow_id)
        )
        counts = {fid: n for fid, n in rows.all()}
    return [
        FlowSummary(
            id=f.id,
            project_id=f.project_id,
            name=f.name,
            scenario=f.scenario,
            description=f.description,
            status=f.status,  # type: ignore[arg-type]
            node_count=counts.get(f.id, 0),
            audit=audits[id(f)],
        )
        for f in flows
    ]


async def list_flows(db: AsyncSession, project_id: uuid.UUID) -> list[FlowSummary]:
    if await db.get(Project, project_id) is None:
        raise ProjectNotFound()
    flows = await db.scalars(
        select(Flow).where(Flow.project_id == project_id).order_by(func.lower(Flow.name))
    )
    return await _summaries(db, list(flows))


async def hop_summaries(
    db: AsyncSession,
    flow_id: uuid.UUID,
    nodes: list[NodeOut],
    edges: list[EdgeOut] | None = None,
) -> list[HopSummary]:
    """US-304/403/1601: completeness of each hop, over LEAF fields only. ``edges`` is the
    branching flow's edges (possibly empty), or None for a linear flow, whose hops are the
    adjacent ``nodes`` in chain order."""
    counts = await queries.hop_counts(db, flow_id)
    used = await queries.used_source_counts(db, flow_id)
    totals = await queries.field_counts(db, {n.dataset_id for n in nodes if n.dataset_id})
    by_id = {n.id: n for n in nodes}
    pairs = (
        [
            (by_id[e.source_node_id], by_id[e.target_node_id])
            for e in edges
            if e.source_node_id in by_id and e.target_node_id in by_id
        ]
        if edges is not None
        else list(pairwise(nodes))
    )
    notes = await hop_notes.flow_notes(db, flow_id)
    hops = []
    for s, t in pairs:
        note = notes.get((s.id, t.id))
        mapped, not_needed = counts.get((s.id, t.id), (0, 0))
        total = None if t.dataset_id is None else totals.get(t.dataset_id, 0)
        hops.append(
            HopSummary(
                source_node_id=s.id,
                target_node_id=t.id,
                mapped=mapped,
                not_needed=not_needed,
                total=total,
                percent=completeness(mapped + not_needed, total),
                unused_sources=None
                if s.dataset_id is None
                else totals.get(s.dataset_id, 0) - used.get((s.id, t.id), 0),
                filter=note.filter_text if note else None,
                join=note.join_text if note else None,
            )
        )
    return hops


def completeness(done: int, total: int | None) -> int | None:
    """US-403 AC2: (mapped + not needed) / total as a whole percent, rounded DOWN so 99.6%
    never shows as 100%. None while there is nothing to count (no dataset, or no fields)."""
    if not total:
        return None
    return min(100, done * 100 // total)


async def flow_out(db: AsyncSession, flow: Flow) -> FlowOut:
    project = await db.get(Project, flow.project_id)
    if project is None:  # deleted since the flow was read
        raise FlowNotFound()
    nodes = await node_outs(db, flow.id)
    edges = await edge_outs(db, flow.id)
    summary = (await _summaries(db, [flow]))[0]
    return FlowOut(
        **summary.model_dump(),
        project_name=project.name,
        can_edit=bool(await editable(db, Flow, [flow.id])),
        my_role=(await my_roles(db, [project.id])).get(project.id),
        nodes=nodes,
        branching=flow.branching,
        edges=edges,
        hops=await hop_summaries(db, flow.id, nodes, edges if flow.branching else None),
    )


async def get_flow(db: AsyncSession, flow_id: uuid.UUID) -> Flow:
    flow = await db.get(Flow, flow_id)
    if flow is None:
        raise FlowNotFound()
    return flow


async def _name_taken(
    db: AsyncSession, project_id: uuid.UUID, name: str, exclude: uuid.UUID | None = None
) -> bool:
    stmt = select(Flow.id).where(
        Flow.project_id == project_id, func.lower(Flow.name) == name.lower()
    )
    if exclude is not None:
        stmt = stmt.where(Flow.id != exclude)
    return (await db.scalar(stmt)) is not None


def _integrity_error(e: IntegrityError) -> Exception | None:
    """Maps a flow write's IntegrityError to the API error, or None for an unexpected one
    (re-raised as is: a 500 is more honest than a wrong 404)."""
    text = str(e.orig)
    if "flow_project_name_lower_key" in text:
        return FlowNameTaken()
    if "flow_project_id_fkey" in text:  # project deleted since it was checked
        return ProjectNotFound()
    if "flow_node_dataset_id_fkey" in text:  # clone: a node's dataset deleted meanwhile
        return DatasetNotFound()
    if "mapping_target_field_id_fkey" in text or "mapping_source_field_id_fkey" in text:
        return FlowCloneFieldChanged()
    return None


async def _flush(db: AsyncSession) -> None:
    """A flush inserts rows before the commit, so a name clash or a deleted project can
    surface here; map it the same way as _commit (else it is a 500)."""
    try:
        await db.flush()
    except IntegrityError as e:
        await db.rollback()
        if (err := _integrity_error(e)) is None:
            raise
        raise err from e


async def _commit(db: AsyncSession) -> None:
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        if (err := _integrity_error(e)) is None:
            raise
        raise err from e
    except StaleDataError as e:  # flow deleted by someone else since it was read
        await db.rollback()
        raise FlowNotFound() from e


async def create_flow(db: AsyncSession, project_id: uuid.UUID, data: FlowCreate) -> Flow:
    """US-302. A template flow gets one empty node per step, in order (positions 1..n);
    a blank flow (no scenario) gets none. A given dataset is linked to its step's node."""
    if await db.get(Project, project_id) is None:
        raise ProjectNotFound()
    if await _name_taken(db, project_id, data.name):
        raise FlowNameTaken()
    dataset_ids = {i for i in data.dataset_ids if i}
    if len(dataset_ids) != await db.scalar(
        select(func.count()).select_from(Dataset).where(Dataset.id.in_(dataset_ids))
    ):
        raise DatasetNotFound()
    await use_in_project(db, project_id, dataset_ids)
    flow = Flow(project_id=project_id, **data.model_dump(exclude={"dataset_ids"}))
    db.add(flow)
    await _flush(db)
    if data.scenario is not None:
        _, types = SCENARIO_TEMPLATES[data.scenario]
        db.add_all(
            FlowNode(flow_id=flow.id, position=i, node_type=t.value, dataset_id=d)
            for i, (t, d) in enumerate(zip_longest(types, data.dataset_ids), start=1)
        )
    await _commit(db)
    await db.refresh(flow)
    return flow


async def update_flow(db: AsyncSession, flow_id: uuid.UUID, data: FlowUpdate) -> Flow:
    flow = await get_flow(db, flow_id)
    changes = data.model_dump(exclude_unset=True)
    for key in ("name", "status"):  # can be changed, not cleared
        if key in changes and changes[key] is None:
            changes.pop(key)
    if "name" in changes and await _name_taken(db, flow.project_id, changes["name"], flow.id):
        raise FlowNameTaken()
    for key, value in changes.items():
        setattr(flow, key, value.value if key == "status" else value)
    await _commit(db)
    await db.refresh(flow)
    return flow


async def delete_flow(db: AsyncSession, flow_id: uuid.UUID) -> None:
    """Deletes the flow with its nodes and mappings via ON DELETE CASCADE.
    Catalogue datasets the nodes point at are only referenced, so they stay."""
    result = await db.execute(delete(Flow).where(Flow.id == flow_id))
    if result.rowcount == 0:  # type: ignore[attr-defined]
        raise FlowNotFound()
    await db.commit()


def _copy_name(name: str, taken: set[str]) -> str:
    """First free one of: name, "name (copy)", "name (copy 2)", ... within 128 characters."""
    n = 1
    candidate = name
    while candidate.lower() in taken:
        suffix = " (copy)" if n == 1 else f" (copy {n})"
        candidate = name[: 128 - len(suffix)].rstrip() + suffix
        n += 1
    return candidate


async def _free_name(
    db: AsyncSession, project_id: uuid.UUID, given: str | None, default: str
) -> str:
    """The given name, refused when taken; without one, the default or its first free copy name."""
    if given is not None:
        if await _name_taken(db, project_id, given):
            raise FlowNameTaken()
        return given
    taken = set(
        await db.scalars(select(func.lower(Flow.name)).where(Flow.project_id == project_id))
    )
    return _copy_name(default, taken)


async def clone_flow(db: AsyncSession, flow_id: uuid.UUID, data: FlowClone) -> Flow:
    """US-305: copies a flow, its nodes (same dataset links) and its mappings (same catalogue
    fields, sources in order, transform type and rule) and its hop notes
    into the same or another project.

    The source flow row is locked FOR SHARE, so node and mapping writes (which lock it FOR
    UPDATE) wait and the copy is a consistent snapshot. The copy starts as a draft; its audit
    stamps are the cloner's (AuditMixin stamps new rows with the current user)."""
    source = await db.scalar(select(Flow).where(Flow.id == flow_id).with_for_update(read=True))
    if source is None:
        raise FlowNotFound()
    project_id = data.project_id or source.project_id
    if await db.get(Project, project_id) is None:
        raise ProjectNotFound()
    if project_id != source.project_id:
        await require_editor(db, "project_id", project_id)
        used = await db.scalars(select(FlowNode.dataset_id).where(FlowNode.flow_id == source.id))
        await use_in_project(db, project_id, used)
    name = await _free_name(db, project_id, data.name, source.name)

    copy = Flow(
        project_id=project_id,
        name=name,
        scenario=source.scenario,
        description=source.description,
        branching=source.branching,
    )
    db.add(copy)
    await _flush(db)

    # Ids are set here so each table is inserted in one flush (nodes, then mappings, then
    # their sources), whatever the flow's size.
    node_ids: dict[uuid.UUID, uuid.UUID] = {}
    for n in await db.scalars(select(FlowNode).where(FlowNode.flow_id == source.id)):
        node_ids[n.id] = uuid.uuid4()
        db.add(
            FlowNode(
                id=node_ids[n.id],
                flow_id=copy.id,
                position=n.position,
                node_type=n.node_type,
                dataset_id=n.dataset_id,
                label=n.label,
            )
        )
    await _flush(db)

    for e in await db.scalars(select(FlowEdge).where(FlowEdge.flow_id == source.id)):
        db.add(
            FlowEdge(
                flow_id=copy.id,
                source_node_id=node_ids[e.source_node_id],
                target_node_id=node_ids[e.target_node_id],
                edge_label=e.edge_label,
            )
        )

    for note in (await hop_notes.flow_notes(db, source.id)).values():
        db.add(
            HopNote(
                flow_id=copy.id,
                source_node_id=node_ids[note.source_node_id],
                target_node_id=node_ids[note.target_node_id],
                filter_text=note.filter_text,
                join_text=note.join_text,
            )
        )

    # US-1701: a reusable rule belongs to one project, so a copy in another project keeps only
    # its text. The lock keeps a rule edit from missing the copies.
    same_project = project_id == source.project_id
    if same_project:
        await db.execute(
            select(MappingRule.id)
            .where(MappingRule.project_id == project_id)
            .with_for_update(read=True)
        )
    mapping_ids: dict[uuid.UUID, uuid.UUID] = {}
    for m in await db.scalars(select(Mapping).where(Mapping.flow_id == source.id)):
        mapping_ids[m.id] = uuid.uuid4()
        db.add(
            Mapping(
                id=mapping_ids[m.id],
                flow_id=copy.id,
                source_node_id=node_ids[m.source_node_id],
                target_node_id=node_ids[m.target_node_id],
                target_field_id=m.target_field_id,
                transform_type=m.transform_type,
                rule=m.rule,
                rule_id=m.rule_id if same_project else None,
                note=m.note,
                # US-2107: cloned flows start with no copied review questions.
            )
        )
    if mapping_ids:
        await _flush(db)
        db.add_all(
            MappingSource(
                mapping_id=mapping_ids[s.mapping_id], position=s.position, field_id=s.field_id
            )
            for s in await db.scalars(
                select(MappingSource).where(MappingSource.mapping_id.in_(mapping_ids))
            )
        )
    await _commit(db)
    await db.refresh(copy)
    return copy


async def connect_datasets(db: AsyncSession, project_id: uuid.UUID, data: ConnectionCreate) -> Flow:
    """US-2208: a draft flow of two nodes, with the confirmed mappings, all or nothing."""
    if await db.get(Project, project_id) is None:
        raise ProjectNotFound()
    source = await db.get(Dataset, data.source_dataset_id)
    target = await db.get(Dataset, data.target_dataset_id)
    if source is None or target is None:
        raise DatasetNotFound()
    await use_in_project(db, project_id, [source.id, target.id])
    default = f"{source.name} to {target.name}"[:128].rstrip()
    flow = Flow(
        project_id=project_id,
        name=await _free_name(db, project_id, data.name, default),
        # Only an explicit connection can hold a label.
        branching=data.label is not None,
    )
    db.add(flow)
    await _flush(db)
    nodes = [
        FlowNode(
            flow_id=flow.id,
            position=i,
            node_type=NODE_TYPE_OF_KIND[DatasetKind(d.kind)].value,
            dataset_id=d.id,
        )
        for i, d in enumerate((source, target), start=1)
    ]
    db.add_all(nodes)
    await _flush(db)
    ends = {"source_node_id": nodes[0].id, "target_node_id": nodes[1].id}
    if data.label is not None:
        db.add(FlowEdge(flow_id=flow.id, edge_label=data.label, **ends))
        await _flush(db)
    if data.mappings:
        rows = [
            MappingRow(target_field_id=m.target_field_id, source_field_ids=[m.source_field_id])
            for m in data.mappings
        ]
        try:
            await write_hop(db, flow.id, nodes[0].id, nodes[1].id, HopSave(rows=rows))
        except IntegrityError as e:  # a field was deleted since the checks
            await db.rollback()
            raise ConnectionFieldChanged() from e
    await _commit(db)
    await db.refresh(flow)
    return flow
