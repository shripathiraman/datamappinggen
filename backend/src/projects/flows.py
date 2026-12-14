"""US-302: flows of a project, created blank or from a scenario template."""

import uuid

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import load_audit_info
from src.projects.constants import SCENARIO_TEMPLATES
from src.projects.exceptions import FlowNameTaken, FlowNotFound, ProjectNotFound
from src.projects.models import Flow, FlowNode, Project
from src.projects.schemas import (
    FlowCreate,
    FlowOut,
    FlowSummary,
    FlowTemplateOut,
    FlowUpdate,
    NodeOut,
)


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


async def flow_out(db: AsyncSession, flow: Flow) -> FlowOut:
    project = await db.get(Project, flow.project_id)
    if project is None:  # deleted since the flow was read
        raise FlowNotFound()
    nodes = list(
        await db.scalars(
            select(FlowNode).where(FlowNode.flow_id == flow.id).order_by(FlowNode.position)
        )
    )
    summary = (await _summaries(db, [flow]))[0]
    return FlowOut(
        **summary.model_dump(),
        project_name=project.name,
        nodes=[NodeOut.model_validate(n) for n in nodes],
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


async def _commit(db: AsyncSession) -> None:
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        # Only the per-project name index can clash: positions are generated here and the
        # project FK was checked under the same transaction (a delete since then -> 404 below).
        if "flow_project_name_lower_key" in str(e.orig):
            raise FlowNameTaken() from e
        raise ProjectNotFound() from e


async def create_flow(db: AsyncSession, project_id: uuid.UUID, data: FlowCreate) -> Flow:
    """US-302. A template flow gets one empty node per step, in order (positions 1..n);
    a blank flow (no scenario) gets none."""
    if await db.get(Project, project_id) is None:
        raise ProjectNotFound()
    if await _name_taken(db, project_id, data.name):
        raise FlowNameTaken()
    flow = Flow(project_id=project_id, **data.model_dump())
    db.add(flow)
    await db.flush()
    if data.scenario is not None:
        _, types = SCENARIO_TEMPLATES[data.scenario]
        db.add_all(
            FlowNode(flow_id=flow.id, position=i, node_type=t.value)
            for i, t in enumerate(types, start=1)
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
    """Deletes the flow with its nodes (and, from E4, its mappings) via ON DELETE CASCADE.
    Catalogue datasets the nodes point at are only referenced, so they stay."""
    result = await db.execute(delete(Flow).where(Flow.id == flow_id))
    if result.rowcount == 0:  # type: ignore[attr-defined]
        raise FlowNotFound()
    await db.commit()
