"""US-2206: lineage as one Excel sheet, for one field across flows or for one flow end to end."""

import io
import uuid
from collections import defaultdict
from collections.abc import Callable, Iterable, Iterator
from itertools import islice

from openpyxl import Workbook
from sqlalchemy.ext.asyncio import AsyncSession

from src.exports.service import _node_label
from src.imports.report import _text_cell
from src.lineage.service import get_field_lineage
from src.mappings import service as mappings_service
from src.mappings.schemas import HopField, HopOut, MappingOut
from src.projects import flows as flows_service

# Paths multiply when a flow splits and joins again, so the sheet has an end.
MAX_ROWS = 50_000

LINEAGE_HEADERS = (
    "Direction",
    "Step",
    "Project",
    "Flow",
    "Hop",
    "Source system",
    "Source dataset",
    "Source field",
    "Source business name",
    "Transformation",
    "Rule",
    "Target system",
    "Target dataset",
    "Target field",
    "Target business name",
)
END_TO_END_HEADERS = ("Path", "Target field", "Business name", "Type")
STEP_HEADERS = ("source fields", "transformation", "rule", "note")


def _workbook(sheet: str, header: Iterable[str], rows: Iterable[list[str]]) -> bytes:
    wb = Workbook(write_only=True)
    ws = wb.create_sheet(sheet)
    ws.freeze_panes = "A2"
    ws.append([_text_cell(ws, h, bold=True) for h in header])
    for row in rows:
        ws.append([_text_cell(ws, value) for value in row])
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


async def export_field_lineage_xlsx(db: AsyncSession, field_id: uuid.UUID) -> tuple[bytes, str]:
    """One row per lineage step of the field, as its lineage page lists them."""
    lineage = await get_field_lineage(db, field_id)
    rows = [
        [
            direction,
            str(e.hop),
            e.flow.project_name,
            e.flow.name,
            f"{e.source_node.name} → {e.target_node.name}",
            e.source_field.system_name,
            e.source_field.dataset_name,
            e.source_field.path,
            e.source_field.business_name or "",
            e.transform_type.value,
            e.rule or "",
            e.target_field.system_name,
            e.target_field.dataset_name,
            e.target_field.path,
            e.target_field.business_name or "",
        ]
        for direction, edges in (
            ("Upstream", lineage.upstream),
            ("Downstream", lineage.downstream),
        )
        for e in edges
    ]
    return _workbook("Lineage", LINEAGE_HEADERS, rows), lineage.field.path


class _Hop:
    """A hop with the lookups needed to walk it from target to source."""

    def __init__(self, hop: HopOut) -> None:
        self.source = hop.source_node
        self.target = hop.target_node
        self.target_fields = hop.target_fields
        self.by_target = {m.target_field_id: m for m in hop.mappings}
        self.paths = {f.id: f.path for f in (*hop.source_fields, *hop.target_fields)}
        self.children: dict[uuid.UUID, list[uuid.UUID]] = defaultdict(list)
        for f in hop.source_fields:
            if f.parent_field_id:
                self.children[f.parent_field_id].append(f.id)

    def with_nested(self, ids: Iterable[uuid.UUID]) -> list[uuid.UUID]:
        """``ids`` and every field below them: reading an object reads what is inside it."""
        found = list(dict.fromkeys(ids))
        seen = set(found)
        for field_id in found:  # grows while it is read
            new = [c for c in self.children[field_id] if c not in seen]
            seen.update(new)
            found.extend(new)
        return found


def _paths_to(node_id: uuid.UUID, incoming: dict[uuid.UUID, list[_Hop]]) -> Iterator[list[_Hop]]:
    """Every chain of hops from a first node to ``node_id``. A flow never has a cycle."""
    if node_id not in incoming:
        yield []
        return
    for hop in incoming[node_id]:
        for before in _paths_to(hop.source.id, incoming):
            yield [*before, hop]


def _step_cells(hop: _Hop, wanted: list[uuid.UUID]) -> tuple[list[str], list[uuid.UUID]]:
    """The cells of one step that fills ``wanted``, and the source fields it reads."""
    mappings = [hop.by_target[t] for t in wanted if t in hop.by_target]

    def text(value: Callable[[MappingOut], str | None]) -> str:
        # Name the field when the step fills several, so each rule can be told apart.
        prefix = len(mappings) > 1
        return "\n".join(
            f"{hop.paths[m.target_field_id]}: {v}" if prefix else v
            for m in mappings
            if (v := value(m))
        )

    def transform(m: MappingOut) -> str | None:
        # A row kept only for its note or question maps nothing yet.
        return m.transform_type.value if m.mapped else None

    sources = list(dict.fromkeys(s for m in mappings for s in m.source_field_ids))
    cells = [
        "\n".join(hop.paths[s] for s in sources),
        text(transform),
        text(lambda m: m.rule),
        text(lambda m: m.note),
    ]
    return cells, hop.with_nested(sources)


def _end_to_end_rows(hops: list[_Hop]) -> Iterator[list[str]]:
    incoming: dict[uuid.UUID, list[_Hop]] = {}
    for hop in hops:
        incoming.setdefault(hop.target.id, []).append(hop)
    starts = {hop.source.id for hop in hops}

    for node_id, into in incoming.items():
        if node_id in starts:
            continue
        fields = into[0].target_fields
        parents = {f.parent_field_id for f in fields}
        leaves: list[HopField] = [f for f in fields if f.id not in parents]
        if not leaves:  # no rows, so don't walk its paths
            continue
        for path in _paths_to(node_id, incoming):
            nodes = [path[0].source, *(hop.target for hop in path)]
            label = " → ".join(_node_label(n) for n in nodes)
            for f in leaves:
                steps: list[list[str]] = []
                wanted = [f.id]
                for hop in reversed(path):
                    cells, wanted = _step_cells(hop, wanted)
                    steps.append(cells)
                chain = [cell for cells in reversed(steps) for cell in cells]
                yield [label, f.path, f.business_name or "", f.data_type, *chain]


async def export_end_to_end_xlsx(db: AsyncSession, flow_id: uuid.UUID) -> tuple[bytes, str]:
    """One row per leaf field of each final node and per path that leads to it. A step nobody
    mapped stays blank."""
    flow = await flows_service.flow_out(db, await flows_service.get_flow(db, flow_id))
    hops = [
        _Hop(await mappings_service.get_hop(db, flow.id, h.source_node_id, h.target_node_id))
        for h in flow.hops
    ]
    rows = list(islice(_end_to_end_rows(hops), MAX_ROWS + 1))
    if len(rows) > MAX_ROWS:
        rows[MAX_ROWS] = [f"Stopped after {MAX_ROWS} rows. This flow has more."]
    steps = (max(map(len, rows), default=0) - len(END_TO_END_HEADERS)) // len(STEP_HEADERS)
    header = [
        *END_TO_END_HEADERS,
        *(f"Step {n} {name}" for n in range(1, steps + 1) for name in STEP_HEADERS),
    ]
    return _workbook("End to end", header, rows), flow.name
