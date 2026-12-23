"""US-801 / US-803: export a flow or whole project to Excel (.xlsx) with hop sheets + summary."""

import io
import re
import uuid

from openpyxl import Workbook
from sqlalchemy.ext.asyncio import AsyncSession

from src.imports.mappings import export_rows
from src.imports.report import _text_cell
from src.imports.templates import MAPPINGS
from src.mappings import service as mappings_service
from src.projects import flows as flows_service
from src.projects import service as projects_service
from src.projects.schemas import FlowOut, HopSummary, NodeOut

SUMMARY_SHEET = "Summary"
UNUSED_SHEET = "Unused source fields"
_INVALID_SHEET_CHARS = re.compile(r"[\\/?*\[\]:]")
_MAX_SHEET_LEN = 31


def _node_label(node: NodeOut) -> str:
    if node.label:
        return node.label
    if node.dataset is not None:
        return node.dataset.name
    return node.node_type.value


def _clean_sheet_part(text: str) -> str:
    cleaned = _INVALID_SHEET_CHARS.sub("-", text).strip(" '")
    return cleaned or "Node"


def _unique_sheet_name(base: str, fallback: str, used_lower: set[str]) -> str:
    """Valid Excel sheet name <= 31 chars, unique across the workbook."""
    candidate = base[:_MAX_SHEET_LEN].rstrip(" '") or fallback
    n = 2
    while candidate.lower() in used_lower:
        suffix = f" ({n})"
        prefix = base[: _MAX_SHEET_LEN - len(suffix)].rstrip(" '")
        candidate = f"{prefix}{suffix}"
        n += 1
    used_lower.add(candidate.lower())
    return candidate


async def _append_flow_hops(
    db: AsyncSession,
    wb: Workbook,
    flow: FlowOut,
    columns: list[str],
    used_lower: set[str],
    *,
    flow_prefix: str = "",
    unused: list[list[str]] | None = None,
) -> list[tuple[int, str, NodeOut, NodeOut, HopSummary]]:
    entries: list[tuple[int, str, NodeOut, NodeOut, HopSummary]] = []
    # US-1601: one sheet per hop, from the flow's hops (its edges when branching).
    by_id = {n.id: n for n in flow.nodes}
    for idx, hop_summary in enumerate(flow.hops, start=1):
        src = by_id[hop_summary.source_node_id]
        tgt = by_id[hop_summary.target_node_id]
        src_label = _clean_sheet_part(_node_label(src))
        tgt_label = _clean_sheet_part(_node_label(tgt))
        base = (
            f"{flow_prefix}{idx}. {src_label} to {tgt_label}"
            if flow_prefix
            else f"{idx}. {src_label} to {tgt_label}"
        )
        sheet_name = _unique_sheet_name(base, f"Hop {idx}", used_lower)
        hop_out = await mappings_service.get_hop(db, flow.id, src.id, tgt.id)
        ws = wb.create_sheet(sheet_name)
        ws.freeze_panes = "A2"
        ws.append([_text_cell(ws, col, bold=True) for col in columns])
        for row in export_rows(hop_out):
            ws.append([_text_cell(ws, row.get(col, "")) for col in columns])
        if unused is not None:
            skip = {f.parent_field_id for f in hop_out.source_fields}
            skip |= {field_id for m in hop_out.mappings for field_id in m.source_field_ids}
            unused.extend(
                [sheet_name, _node_label(src), _node_label(tgt), f.path, f.data_type]
                for f in hop_out.source_fields
                if f.id not in skip
            )
        entries.append((idx, sheet_name, src, tgt, hop_summary))
    return entries


async def export_flow_xlsx(db: AsyncSession, flow_id: uuid.UUID) -> tuple[bytes, str]:
    """US-801: build an .xlsx workbook for ``flow_id`` and return ``(bytes, flow_name)``."""
    flow: FlowOut = await flows_service.flow_out(db, await flows_service.get_flow(db, flow_id))

    wb = Workbook(write_only=True)
    used_lower = {SUMMARY_SHEET.lower(), UNUSED_SHEET.lower()}
    columns = [c.name for c in MAPPINGS.columns] + list(MAPPINGS.export_only)

    unused: list[list[str]] = []
    hop_entries = await _append_flow_hops(db, wb, flow, columns, used_lower, unused=unused)

    # US-2204: source fields no mapping of their hop reads.
    ws = wb.create_sheet(UNUSED_SHEET)
    ws.freeze_panes = "A2"
    header = ("Sheet", "Source", "Target", "Source field", "Type")
    ws.append([_text_cell(ws, h, bold=True) for h in header])
    for row in unused:
        ws.append([_text_cell(ws, value) for value in row])

    summary = wb.create_sheet(SUMMARY_SHEET)
    summary.append(
        [_text_cell(summary, "Field", bold=True), _text_cell(summary, "Value", bold=True)]
    )
    total_mapped = sum(h.mapped for h in flow.hops)
    total_not_needed = sum(h.not_needed for h in flow.hops)
    total_fields = sum(h.total or 0 for h in flow.hops)
    for label, val in (
        ("Project", flow.project_name),
        ("Flow", flow.name),
        ("Status", str(flow.status)),
        ("Description", flow.description or ""),
        ("Hops", str(len(flow.hops))),
        ("Total mapped", str(total_mapped)),
        ("Total not needed", str(total_not_needed)),
        ("Total target fields", str(total_fields)),
    ):
        summary.append([_text_cell(summary, label, bold=True), _text_cell(summary, val)])

    if hop_entries:
        summary.append([])
        summary.append(
            [
                _text_cell(summary, h, bold=True)
                for h in (
                    "Hop",
                    "Sheet",
                    "Source",
                    "Target",
                    "Mapped",
                    "Not needed",
                    "Total",
                    "Completeness",
                    "Filter",
                    "Join",
                )
            ]
        )
        for idx, sheet_name, src, tgt, h in hop_entries:
            summary.append(
                [
                    _text_cell(summary, str(idx)),
                    _text_cell(summary, sheet_name),
                    _text_cell(summary, _node_label(src)),
                    _text_cell(summary, _node_label(tgt)),
                    _text_cell(summary, str(h.mapped)),
                    _text_cell(summary, str(h.not_needed)),
                    _text_cell(summary, str(h.total) if h.total is not None else ""),
                    _text_cell(summary, f"{h.percent}%" if h.percent is not None else ""),
                    _text_cell(summary, h.filter or ""),
                    _text_cell(summary, h.join or ""),
                ]
            )

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue(), flow.name


async def export_project_xlsx(db: AsyncSession, project_id: uuid.UUID) -> tuple[bytes, str]:
    """US-803: build an .xlsx workbook for all flows of ``project_id``."""
    project = await projects_service.get_project(db, project_id)
    flow_summaries = await flows_service.list_flows(db, project_id)

    wb = Workbook(write_only=True)
    used_lower = {SUMMARY_SHEET.lower()}
    columns = [c.name for c in MAPPINGS.columns] + list(MAPPINGS.export_only)

    all_hops: list[tuple[FlowOut, int, str, NodeOut, NodeOut, HopSummary]] = []
    for fs in flow_summaries:
        flow = await flows_service.flow_out(db, await flows_service.get_flow(db, fs.id))
        prefix = f"{_clean_sheet_part(flow.name)[:12]} "
        entries = await _append_flow_hops(db, wb, flow, columns, used_lower, flow_prefix=prefix)
        for idx, sheet_name, src, tgt, h in entries:
            all_hops.append((flow, idx, sheet_name, src, tgt, h))

    summary = wb.create_sheet(SUMMARY_SHEET)
    summary.append(
        [_text_cell(summary, "Field", bold=True), _text_cell(summary, "Value", bold=True)]
    )
    total_mapped = sum(h.mapped for _, _, _, _, _, h in all_hops)
    total_not_needed = sum(h.not_needed for _, _, _, _, _, h in all_hops)
    total_fields = sum(h.total or 0 for _, _, _, _, _, h in all_hops)
    for label, val in (
        ("Project", project.name),
        ("Description", project.description or ""),
        ("Flows", str(len(flow_summaries))),
        ("Total hops", str(len(all_hops))),
        ("Total mapped", str(total_mapped)),
        ("Total not needed", str(total_not_needed)),
        ("Total target fields", str(total_fields)),
    ):
        summary.append([_text_cell(summary, label, bold=True), _text_cell(summary, val)])

    if all_hops:
        summary.append([])
        summary.append(
            [
                _text_cell(summary, h, bold=True)
                for h in (
                    "Flow",
                    "Status",
                    "Hop",
                    "Sheet",
                    "Source",
                    "Target",
                    "Mapped",
                    "Not needed",
                    "Total",
                    "Completeness",
                    "Filter",
                    "Join",
                )
            ]
        )
        for flow, idx, sheet_name, src, tgt, h in all_hops:
            summary.append(
                [
                    _text_cell(summary, flow.name),
                    _text_cell(summary, str(flow.status)),
                    _text_cell(summary, str(idx)),
                    _text_cell(summary, sheet_name),
                    _text_cell(summary, _node_label(src)),
                    _text_cell(summary, _node_label(tgt)),
                    _text_cell(summary, str(h.mapped)),
                    _text_cell(summary, str(h.not_needed)),
                    _text_cell(summary, str(h.total) if h.total is not None else ""),
                    _text_cell(summary, f"{h.percent}%" if h.percent is not None else ""),
                    _text_cell(summary, h.filter or ""),
                    _text_cell(summary, h.join or ""),
                ]
            )

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue(), project.name
