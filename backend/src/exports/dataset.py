"""US-802: export a dataset's fields to Excel using the US-501/US-502 FIELDS contract."""

import io
import uuid

from openpyxl import Workbook
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.catalogue import service as catalogue_service
from src.catalogue.models import Dataset, Field, System
from src.imports.report import _text_cell
from src.imports.templates import FIELDS


def dataset_to_xlsx(system: System, dataset: Dataset, fields: list[Field]) -> bytes:
    """Serialize a dataset's fields into an .xlsx workbook matching ``FIELDS.columns``."""
    wb = Workbook(write_only=True)
    ws = wb.create_sheet(FIELDS.sheet)
    ws.freeze_panes = "A2"
    ws.append([_text_cell(ws, col.name, bold=True) for col in FIELDS.columns])
    for f in fields:
        cells = [
            system.name,
            system.kind,
            dataset.name,
            dataset.kind,
            f.path,
            f.data_type,
            str(f.length) if f.length is not None else "",
            str(f.precision) if f.precision is not None else "",
            str(f.scale) if f.scale is not None else "",
            "yes" if f.nullable else "no",
            "yes" if f.is_key else "no",
            "yes" if f.sensitive else "no",
            f.business_name or "",
            f.description or "",
            f.example or "",
            f.allowed_values or "",
        ]
        ws.append([_text_cell(ws, c) for c in cells])

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


async def export_dataset_xlsx(db: AsyncSession, dataset_id: uuid.UUID) -> tuple[bytes, Dataset]:
    """Load dataset, system and fields ordered by ``Field.path`` and render the workbook."""
    dataset = await catalogue_service.get_dataset(db, dataset_id)
    system = await catalogue_service.get_system(db, dataset.system_id)
    stmt = select(Field).where(Field.dataset_id == dataset_id).order_by(Field.path)
    fields = list(await db.scalars(stmt))
    return dataset_to_xlsx(system, dataset, fields), dataset
