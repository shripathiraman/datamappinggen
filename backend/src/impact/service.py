import io
import uuid
from collections import defaultdict
from typing import Literal

from openpyxl import Workbook
from sqlalchemy import ARRAY, Select, Uuid, any_, cast, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.catalogue.exceptions import DatasetNotFound, FieldNotFound
from src.catalogue.models import Dataset, Field, System
from src.catalogue.schemas import NodeRef
from src.catalogue.service import field_and_descendant_ids
from src.impact.schemas import ImpactReportOut, ImpactRow
from src.imports.report import _text_cell
from src.lineage.service import MAX_STEPS
from src.mappings.constants import TransformType
from src.mappings.models import Mapping, MappingSource
from src.projects.exceptions import FlowNotFound
from src.projects.models import Flow, FlowNode, Project
from src.questions.constants import UNRESOLVED_STATUS_VALUES
from src.questions.models import Question
from src.rules.models import LOOKUP_FIELDS, MappingRule

IMPACT_SHEET = "Impact report"
SUMMARY_SHEET = "Summary"
IMPACT_HEADERS = [
    "Project",
    "Flow",
    "Source node",
    "Target node",
    "Side",
    "Impacted field",
    "Business name",
    "Sensitive",
    "Source paths",
    "Target path",
    "Transform type",
    "Transform rule",
    "Note",
    "Open question",
    "Step",
]


def _node_name(node_type: str, label: str | None, dataset_name: str | None) -> str:
    return label or dataset_name or node_type.upper()


async def _build_rows(db: AsyncSession, field_ids: list[uuid.UUID]) -> tuple[list[ImpactRow], bool]:
    """The mappings that use the fields (step 1), then those that read what these write, and so
    on. A field is followed once, so a loop ends. Later steps stop at ``MAX_STEPS`` rows: True
    then says that there are more."""
    rows: list[ImpactRow] = []
    seen: set[uuid.UUID] = set()
    reached = set(field_ids)
    step = 0
    while reached:
        step += 1
        found = await _rows_at(db, reached, step)
        if found and step > 1 and len(rows) + len(found) > MAX_STEPS:
            return rows + found[: max(0, MAX_STEPS - len(rows))], True
        rows += found
        seen |= reached
        reached = {r.target_field_id for r in found if r.side != "target"} - seen
    return rows, False


async def _rows_at(db: AsyncSession, field_ids: set[uuid.UUID], step: int) -> list[ImpactRow]:

    src_node = aliased(FlowNode)
    tgt_node = aliased(FlowNode)
    src_ds = aliased(Dataset)
    tgt_ds = aliased(Dataset)
    tgt_field = aliased(Field)
    imp_field = aliased(Field)

    has_open_question = (
        select(Question.id)
        .where(
            Question.mapping_id == Mapping.id,
            Question.status.in_(UNRESOLVED_STATUS_VALUES),
        )
        .correlate(Mapping)
        .exists()
        .label("open_question")
    )

    def rows_for(field: type[Field]) -> Select:
        """The columns of a report row; the caller joins ``field``, the impacted one."""
        return (
            select(
                Mapping.id.label("mapping_id"),
                Project.id.label("project_id"),
                Project.name.label("project_name"),
                Flow.id.label("flow_id"),
                Flow.name.label("flow_name"),
                src_node.id.label("source_node_id"),
                src_node.node_type.label("source_node_type"),
                src_node.label.label("source_node_label"),
                src_ds.name.label("source_dataset_name"),
                tgt_node.id.label("target_node_id"),
                tgt_node.node_type.label("target_node_type"),
                tgt_node.label.label("target_node_label"),
                tgt_ds.name.label("target_dataset_name"),
                field.id.label("field_id"),
                field.path.label("field_path"),
                field.business_name.label("field_business_name"),
                field.sensitive.label("field_sensitive"),
                field.dataset_id.label("dataset_id"),
                tgt_field.id.label("target_field_id"),
                tgt_field.path.label("target_path"),
                Mapping.transform_type,
                Mapping.rule,
                Mapping.note,
                has_open_question,
            )
            .select_from(Mapping)
            .join(tgt_field, tgt_field.id == Mapping.target_field_id)
            .join(Flow, Flow.id == Mapping.flow_id)
            .join(Project, Project.id == Flow.project_id)
            .join(src_node, src_node.id == Mapping.source_node_id)
            .outerjoin(src_ds, src_ds.id == src_node.dataset_id)
            .join(tgt_node, tgt_node.id == Mapping.target_node_id)
            .outerjoin(tgt_ds, tgt_ds.id == tgt_node.dataset_id)
            # One array parameter: big datasets have more fields than a query may have parameters.
            .where(field.id == any_(cast(list(field_ids), ARRAY(Uuid))))
        )

    statements: dict[Literal["source", "target", "lookup"], Select] = {
        "source": rows_for(imp_field)
        .join(MappingSource, MappingSource.mapping_id == Mapping.id)
        .join(imp_field, imp_field.id == MappingSource.field_id),
        # US-1702: the reusable lookup that the mapping uses reads the field.
        "lookup": rows_for(imp_field)
        .join(MappingRule, MappingRule.id == Mapping.rule_id)
        .join(imp_field, imp_field.id.in_(LOOKUP_FIELDS)),
    }
    if step == 1:  # Further on, what else writes a field is not affected by the change.
        statements["target"] = rows_for(tgt_field)
    tagged = [
        (side, row)
        for side, stmt in statements.items()
        for row in (await db.execute(stmt)).mappings()
    ]

    if not tagged:
        return []

    mapping_ids = {r["mapping_id"] for _, r in tagged}
    src_path_rows = (
        await db.execute(
            select(MappingSource.mapping_id, Field.path)
            .join(Field, Field.id == MappingSource.field_id)
            .where(MappingSource.mapping_id == any_(cast(list(mapping_ids), ARRAY(Uuid))))
            .order_by(MappingSource.mapping_id, MappingSource.position)
        )
    ).all()
    sources_by_mapping: dict[uuid.UUID, list[str]] = defaultdict(list)
    for m_id, path in src_path_rows:
        sources_by_mapping[m_id].append(path)

    rows = [
        ImpactRow(
            mapping_id=r["mapping_id"],
            project_id=r["project_id"],
            project_name=r["project_name"],
            flow_id=r["flow_id"],
            flow_name=r["flow_name"],
            source_node=NodeRef(
                id=r["source_node_id"],
                name=_node_name(
                    r["source_node_type"], r["source_node_label"], r["source_dataset_name"]
                ),
            ),
            target_node=NodeRef(
                id=r["target_node_id"],
                name=_node_name(
                    r["target_node_type"], r["target_node_label"], r["target_dataset_name"]
                ),
            ),
            side=side,
            field_id=r["field_id"],
            field_path=r["field_path"],
            field_business_name=r["field_business_name"],
            field_sensitive=r["field_sensitive"],
            dataset_id=r["dataset_id"],
            source_paths=sources_by_mapping[r["mapping_id"]],
            target_field_id=r["target_field_id"],
            target_path=r["target_path"],
            transform_type=TransformType(r["transform_type"]),
            rule=r["rule"],
            note=r["note"],
            open_question=r["open_question"],
            step=step,
        )
        for side, r in tagged
    ]
    rows.sort(
        key=lambda x: (
            x.project_name.lower(),
            x.flow_name.lower(),
            x.field_path,
            x.side,
            str(x.mapping_id),
        )
    )
    return rows


def _summarize(
    *,
    subject_kind: Literal["field", "dataset", "flow"],
    subject_id: uuid.UUID,
    subject_name: str,
    system_id: uuid.UUID | None = None,
    system_name: str | None = None,
    dataset_id: uuid.UUID | None = None,
    dataset_name: str | None = None,
    project_id: uuid.UUID | None = None,
    project_name: str | None = None,
    rows: list[ImpactRow],
    truncated: bool,
) -> ImpactReportOut:
    return ImpactReportOut(
        subject_kind=subject_kind,
        subject_id=subject_id,
        subject_name=subject_name,
        system_id=system_id,
        system_name=system_name,
        dataset_id=dataset_id,
        dataset_name=dataset_name,
        project_id=project_id,
        project_name=project_name,
        project_count=len({r.project_id for r in rows}),
        flow_count=len({r.flow_id for r in rows}),
        mapping_count=len({r.mapping_id for r in rows}),
        rows=rows,
        truncated=truncated,
    )


async def get_field_impact(db: AsyncSession, field_id: uuid.UUID) -> ImpactReportOut:
    """US-703: impact report for a single catalogue field."""
    meta = (
        (
            await db.execute(
                select(
                    Field.id,
                    Field.path,
                    Dataset.id.label("dataset_id"),
                    Dataset.name.label("dataset_name"),
                    System.id.label("system_id"),
                    System.name.label("system_name"),
                )
                .join(Dataset, Dataset.id == Field.dataset_id)
                .join(System, System.id == Dataset.system_id)
                .where(Field.id == field_id)
            )
        )
        .mappings()
        .first()
    )
    if meta is None:
        raise FieldNotFound()

    field_ids = await field_and_descendant_ids(db, meta["dataset_id"], meta["path"], field_id)
    rows, truncated = await _build_rows(db, field_ids)
    return _summarize(
        subject_kind="field",
        subject_id=meta["id"],
        subject_name=meta["path"],
        system_id=meta["system_id"],
        system_name=meta["system_name"],
        dataset_id=meta["dataset_id"],
        dataset_name=meta["dataset_name"],
        rows=rows,
        truncated=truncated,
    )


async def get_dataset_impact(db: AsyncSession, dataset_id: uuid.UUID) -> ImpactReportOut:
    """US-703: impact report across all fields of a catalogue dataset."""
    meta = (
        (
            await db.execute(
                select(
                    Dataset.id,
                    Dataset.name,
                    System.id.label("system_id"),
                    System.name.label("system_name"),
                )
                .join(System, System.id == Dataset.system_id)
                .where(Dataset.id == dataset_id)
            )
        )
        .mappings()
        .first()
    )
    if meta is None:
        raise DatasetNotFound()

    field_ids = list(await db.scalars(select(Field.id).where(Field.dataset_id == dataset_id)))
    rows, truncated = await _build_rows(db, field_ids)
    return _summarize(
        subject_kind="dataset",
        subject_id=meta["id"],
        subject_name=meta["name"],
        system_id=meta["system_id"],
        system_name=meta["system_name"],
        dataset_id=meta["id"],
        dataset_name=meta["name"],
        rows=rows,
        truncated=truncated,
    )


async def get_flow_impact(db: AsyncSession, flow_id: uuid.UUID) -> ImpactReportOut:
    """US-706: external projects, flows and mappings sharing datasets touched by ``flow_id``."""
    flow = await db.get(Flow, flow_id)
    if flow is None:
        raise FlowNotFound()
    project = await db.get(Project, flow.project_id)

    dataset_ids = list(
        await db.scalars(
            select(FlowNode.dataset_id)
            .where(FlowNode.flow_id == flow_id, FlowNode.dataset_id.is_not(None))
            .distinct()
        )
    )
    field_ids = (
        list(await db.scalars(select(Field.id).where(Field.dataset_id.in_(dataset_ids))))
        if dataset_ids
        else []
    )
    all_rows, truncated = await _build_rows(db, field_ids)
    rows = [r for r in all_rows if r.flow_id != flow_id]
    return _summarize(
        subject_kind="flow",
        subject_id=flow.id,
        subject_name=flow.name,
        project_id=flow.project_id,
        project_name=project.name if project else None,
        rows=rows,
        truncated=truncated,
    )


def impact_to_xlsx(report: ImpactReportOut) -> bytes:
    """US-703 AC2: export the impact report rows as an .xlsx workbook."""
    wb = Workbook(write_only=True)

    ws = wb.create_sheet(IMPACT_SHEET)
    ws.freeze_panes = "A2"
    ws.append([_text_cell(ws, h, bold=True) for h in IMPACT_HEADERS])
    for r in report.rows:
        cells = [
            r.project_name,
            r.flow_name,
            r.source_node.name,
            r.target_node.name,
            r.side,
            r.field_path,
            r.field_business_name or "",
            "Yes" if r.field_sensitive else "No",
            ", ".join(r.source_paths),
            r.target_path,
            r.transform_type.value,
            r.rule or "",
            r.note or "",
            "Yes" if r.open_question else "No",
            str(r.step),
        ]
        ws.append([_text_cell(ws, c) for c in cells])

    summary = wb.create_sheet(SUMMARY_SHEET)
    summary.append(
        [_text_cell(summary, "Field", bold=True), _text_cell(summary, "Value", bold=True)]
    )
    summary_rows = [("Subject type", report.subject_kind)]
    if report.system_name:
        summary_rows.append(("System", report.system_name))
    if report.dataset_name:
        summary_rows.append(("Dataset", report.dataset_name))
    summary_rows.extend(
        [
            ("Subject", report.subject_name),
            ("Affected projects", str(report.project_count)),
            ("Affected flows", str(report.flow_count)),
            ("Affected mappings", str(report.mapping_count)),
            ("Report rows", str(len(report.rows))),
            ("Covers", "Only projects you can access"),
            ("Complete", "No, further steps were left out" if report.truncated else "Yes"),
        ]
    )
    for label, val in summary_rows:
        summary.append([_text_cell(summary, label, bold=True), _text_cell(summary, val)])

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()
