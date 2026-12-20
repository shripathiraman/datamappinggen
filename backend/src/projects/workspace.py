"""US-1901: role- and state-aware Workspace command center summary."""

import uuid
from collections import defaultdict
from itertools import pairwise

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.catalogue.models import Dataset, Field, System
from src.mappings import queries
from src.mappings.constants import TransformType
from src.mappings.models import Mapping, MappingSource
from src.projects import sample_data
from src.projects.constants import FlowStatus
from src.projects.flows import completeness
from src.projects.models import Flow, FlowEdge, FlowNode, Project
from src.projects.schemas import (
    SampleDataStatus,
    WorkspaceAttentionDataset,
    WorkspaceAttentionFlow,
    WorkspaceCounts,
    WorkspaceRecentFlow,
    WorkspaceScenarioFlow,
    WorkspaceSummary,
)
from src.questions.constants import QuestionStatus
from src.questions.models import Question


async def get_workspace_summary(db: AsyncSession, *, is_admin: bool) -> WorkspaceSummary:
    """Aggregate live workspace KPIs, recent flows, attention items, and sample status."""
    project_total = await db.scalar(select(func.count()).select_from(Project)) or 0
    non_sample_projects = (
        await db.scalar(select(func.count()).select_from(Project).where(~Project.is_sample)) or 0
    )

    flow_rows = (
        await db.execute(
            select(Flow, Project.name, Project.is_sample)
            .join(Project, Project.id == Flow.project_id)
            .order_by(Flow.updated_at.desc(), Flow.id.desc())
        )
    ).all()

    flows_draft = sum(1 for flow, _, _ in flow_rows if flow.status == FlowStatus.DRAFT.value)
    flows_done = sum(1 for flow, _, _ in flow_rows if flow.status == FlowStatus.DONE.value)

    # Nodes per flow in position order, plus leaf field counts for linked target datasets.
    node_rows = (
        await db.execute(
            select(FlowNode.flow_id, FlowNode.id, FlowNode.dataset_id).order_by(
                FlowNode.flow_id, FlowNode.position
            )
        )
    ).all()
    nodes_by_flow: dict[uuid.UUID, list[tuple[uuid.UUID, uuid.UUID | None]]] = defaultdict(list)
    # US-1601: a branching flow's hops are its edges, not adjacent positions.
    edges_by_flow: dict[uuid.UUID, list[tuple[uuid.UUID, uuid.UUID]]] = defaultdict(list)
    for fid, sid, tid in (
        await db.execute(select(FlowEdge.flow_id, FlowEdge.source_node_id, FlowEdge.target_node_id))
    ).all():
        edges_by_flow[fid].append((sid, tid))
    dataset_ids: set[uuid.UUID] = set()
    for fid, nid, did in node_rows:
        nodes_by_flow[fid].append((nid, did))
        if did is not None:
            dataset_ids.add(did)

    field_totals = await queries.field_counts(db, dataset_ids)

    # Bulk hop counts across all flows (matching queries.hop_counts leaf-field semantics).
    not_needed_expr = Mapping.transform_type == TransformType.NOT_NEEDED.value
    has_source = select(MappingSource.mapping_id).where(MappingSource.mapping_id == Mapping.id)
    mapped_expr = ~not_needed_expr & (
        (Mapping.transform_type != TransformType.DIRECT.value) | has_source.exists()
    )
    hop_rows = (
        await db.execute(
            select(
                Mapping.flow_id,
                Mapping.source_node_id,
                Mapping.target_node_id,
                func.count().filter(mapped_expr),
                func.count().filter(not_needed_expr),
            )
            .join(Field, Field.id == Mapping.target_field_id)
            .where(queries._is_leaf())
            .group_by(Mapping.flow_id, Mapping.source_node_id, Mapping.target_node_id)
        )
    ).all()
    hop_counts_map: dict[tuple[uuid.UUID, uuid.UUID, uuid.UUID], tuple[int, int]] = {
        (fid, sid, tid): (int(m), int(nn)) for fid, sid, tid, m, nn in hop_rows
    }

    # Open questions per flow (US-2107/US-2108: read from question table).
    mapping_oq_rows = (
        await db.execute(
            select(Mapping.flow_id, func.count())
            .join(Question, Question.mapping_id == Mapping.id)
            .where(Question.status == QuestionStatus.OPEN.value)
            .group_by(Mapping.flow_id)
        )
    ).all()
    direct_oq_rows = (
        await db.execute(
            select(Question.flow_id, func.count())
            .where(
                Question.flow_id.is_not(None),
                Question.status == QuestionStatus.OPEN.value,
            )
            .group_by(Question.flow_id)
        )
    ).all()
    oq_by_flow: dict[uuid.UUID, int] = {}
    for fid, cnt in (*mapping_oq_rows, *direct_oq_rows):
        if fid is not None:
            oq_by_flow[fid] = oq_by_flow.get(fid, 0) + int(cnt)
    total_open_questions = int(
        await db.scalar(
            select(func.count())
            .select_from(Question)
            .where(Question.status == QuestionStatus.OPEN.value)
        )
        or 0
    )

    # Drift fields (missing_in_source=True) total + top datasets.
    drift_rows = (
        await db.execute(
            select(Dataset.id, Dataset.name, System.name, func.count())
            .join(Field, Field.dataset_id == Dataset.id)
            .join(System, System.id == Dataset.system_id)
            .where(Field.missing_in_source)
            .group_by(Dataset.id, Dataset.name, System.name)
            .order_by(func.count().desc(), Dataset.name)
        )
    ).all()
    total_drift_fields = sum(int(cnt) for _, _, _, cnt in drift_rows)
    attention_drift_datasets = [
        WorkspaceAttentionDataset(
            dataset_id=did,
            dataset_name=dname,
            system_name=sname,
            count=int(cnt),
        )
        for did, dname, sname, cnt in drift_rows[:5]
    ]

    # Compute overall completeness + per-flow metrics.
    overall_done = 0
    overall_total = 0
    flow_metrics: dict[uuid.UUID, tuple[int, int, int]] = {}
    for flow, _, _ in flow_rows:
        nodes = nodes_by_flow.get(flow.id, [])
        f_mapped = 0
        f_not_needed = 0
        f_total = 0
        ds_of = dict(nodes)
        pairs = (
            [(s, t, ds_of.get(t)) for s, t in edges_by_flow.get(flow.id, [])]
            if flow.branching
            else [(s, t, t_ds) for (s, _), (t, t_ds) in pairwise(nodes)]
        )
        for sid, tid, t_ds_id in pairs:
            m, nn = hop_counts_map.get((flow.id, sid, tid), (0, 0))
            f_mapped += m
            f_not_needed += nn
            if t_ds_id is not None:
                t_count = field_totals.get(t_ds_id, 0)
                f_total += t_count
                overall_done += min(t_count, m + nn)
                overall_total += t_count
        flow_metrics[flow.id] = (f_mapped, f_not_needed, f_total)

    recent_flows = [
        WorkspaceRecentFlow(
            id=flow.id,
            name=flow.name,
            project_id=flow.project_id,
            project_name=project_name,
            scenario=flow.scenario,
            status=FlowStatus(flow.status),
            updated_at=flow.updated_at,
            mapped=flow_metrics[flow.id][0],
            not_needed=flow_metrics[flow.id][1],
            total=flow_metrics[flow.id][2],
            completeness_percent=completeness(
                flow_metrics[flow.id][0] + flow_metrics[flow.id][1],
                flow_metrics[flow.id][2] or None,
            ),
            open_questions=oq_by_flow.get(flow.id, 0),
        )
        for flow, project_name, _ in flow_rows[:5]
    ]

    # Attention: flows with open questions, sorted by count desc.
    flows_with_oq = [
        (flow, project_name, oq_by_flow[flow.id])
        for flow, project_name, _ in flow_rows
        if oq_by_flow.get(flow.id, 0) > 0
    ]
    flows_with_oq.sort(key=lambda item: (-item[2], item[0].name.casefold()))
    attention_open_questions = [
        WorkspaceAttentionFlow(
            flow_id=flow.id,
            flow_name=flow.name,
            project_id=flow.project_id,
            project_name=project_name,
            count=cnt,
        )
        for flow, project_name, cnt in flows_with_oq[:5]
    ]

    # Map scenario 1..5 to a loaded sample flow when present (preferring non-draft or first match).
    scenario_sample_flows: dict[int, WorkspaceScenarioFlow] = {}
    for flow, project_name, is_sample in flow_rows:
        if (
            is_sample
            and flow.scenario in (1, 2, 3, 4, 5)
            and flow.scenario not in scenario_sample_flows
        ):
            scenario_sample_flows[flow.scenario] = WorkspaceScenarioFlow(
                flow_id=flow.id,
                flow_name=flow.name,
                project_name=project_name,
            )

    sample_info: SampleDataStatus | None = None
    if is_admin:
        raw_status = await sample_data.sample_status(db)
        sample_info = SampleDataStatus(**raw_status)

    return WorkspaceSummary(
        counts=WorkspaceCounts(
            projects=project_total,
            non_sample_projects=non_sample_projects,
            flows=len(flow_rows),
            flows_draft=flows_draft,
            flows_done=flows_done,
            completeness_percent=completeness(overall_done, overall_total or None),
            open_questions=total_open_questions,
            drift_fields=total_drift_fields,
        ),
        recent_flows=recent_flows,
        attention_open_questions=attention_open_questions,
        attention_drift_datasets=attention_drift_datasets,
        scenario_sample_flows=scenario_sample_flows,
        sample_data=sample_info,
    )
