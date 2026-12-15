"""US-801: export a flow's mappings to Excel (.xlsx) with one sheet per hop + summary."""

import io
import re
import uuid
from itertools import pairwise

from openpyxl import Workbook
from sqlalchemy.ext.asyncio import AsyncSession

from src.imports.mappings import export_rows
from src.imports.report import _text_cell
from src.imports.templates import MAPPINGS
from src.mappings import service as mappings_service
from src.projects import flows as flows_service
from src.projects.schemas import FlowOut, HopSummary, NodeOut

SUMMARY_SHEET = "Summary"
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


def _hop_sheet_name(index: int, source: NodeOut, target: NodeOut, used_lower: set[str]) -> str:
    """Valid Excel sheet name <= 31 chars, unique across the workbook."""
    src_label = _clean_sheet_part(_node_label(source))
    tgt_label = _clean_sheet_part(_node_label(target))
    base = f"{index}. {src_label} to {tgt_label}"
    candidate = base[:_MAX_SHEET_LEN].rstrip(" '")
    if not candidate:
        candidate = f"Hop {index}"
    n = 2
    while candidate.lower() in used_lower:
        suffix = f" ({n})"
        prefix = base[: _MAX_SHEET_LEN - len(suffix)].rstrip(" '")
        candidate = f"{prefix}{suffix}"
        n += 1
    used_lower.add(candidate.lower())
    return candidate


async def export_flow_xlsx(db: AsyncSession, flow_id: uuid.UUID) -> tuple[bytes, str]:
    """Build an .xlsx workbook for ``flow_id`` and return ``(bytes, flow_name)``."""
    flow: FlowOut = await flows_service.flow_out(db, await flows_service.get_flow(db, flow_id))

    wb = Workbook(write_only=True)
    used_lower = {SUMMARY_SHEET.lower()}
    columns = [c.name for c in MAPPINGS.columns]

    hop_entries: list[tuple[int, str, NodeOut, NodeOut, HopSummary]] = []
    for idx, ((src, tgt), hop_summary) in enumerate(
        zip(pairwise(flow.nodes), flow.hops, strict=True), start=1
    ):
        sheet_name = _hop_sheet_name(idx, src, tgt, used_lower)
        hop_out = await mappings_service.get_hop(db, flow_id, src.id, tgt.id)
        ws = wb.create_sheet(sheet_name)
        ws.freeze_panes = "A2"
        ws.append([_text_cell(ws, col, bold=True) for col in columns])
        for row in export_rows(hop_out):
            ws.append([_text_cell(ws, row.get(col, "")) for col in columns])
        hop_entries.append((idx, sheet_name, src, tgt, hop_summary))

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
                ]
            )

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue(), flow.name
