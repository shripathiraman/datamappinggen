"""US-504: the error report, the rows an import rejected with the reasons in an ``error`` column.

It keeps the uploaded file's columns and cells as they were read, so people can fix the rows
in place and upload the report again: the importers ignore the ``error`` column. It comes back
in the format that was uploaded (.xlsx or CSV), with the template's sheet name, so a fixed
workbook is read like the template.
"""

import csv
import io
from dataclasses import dataclass

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Font

from src.imports.reader import Row, Table
from src.imports.templates import ERROR_COLUMN


@dataclass(frozen=True)
class ErrorReport:
    header: list[str]
    # Each rejected row's cells (padded or cut to the header) and its reasons.
    rows: list[tuple[list[str], str]]


def error_report(table: Table, errors: dict[int, list[str]]) -> ErrorReport:
    """``errors`` maps a row number of the file to the reasons it was rejected."""
    width = len(table.header)
    header = [h for h in table.header if h != ERROR_COLUMN]
    # A report uploaded again has an error column already; replace it rather than add a second.
    keep = [i for i, h in enumerate(table.header) if h != ERROR_COLUMN]

    def cells(row: Row) -> list[str]:
        padded = (row.cells + [""] * width)[:width]
        return [padded[i] for i in keep]

    def reasons(row: Row) -> str:
        text = "; ".join(errors[row.number])
        # Cells past the last column have no column to go in; keep them in the reason so a
        # value split by a stray comma can still be put back together.
        if extra := [c for c in row.cells[width:] if c.strip()]:
            text += "; cells past the last column: " + " | ".join(extra)
        return text

    return ErrorReport(
        header=[*header, ERROR_COLUMN],
        rows=[(cells(row), reasons(row)) for row in table.rows if row.number in errors],
    )


def _text_cell(ws, value: str, bold: bool = False) -> WriteOnlyCell:
    # Excel refuses control characters, such as the line break Word pastes (\x0b).
    cell = WriteOnlyCell(ws, value=ILLEGAL_CHARACTERS_RE.sub(" ", value))
    # Always text: a cell such as "=a+b" (an expression rule) must not become a formula,
    # and 007 must stay 007.
    cell.data_type = "s"
    cell.number_format = "@"
    if bold:
        cell.font = Font(bold=True)
    return cell


def to_xlsx(report: ErrorReport, sheet: str) -> bytes:
    wb = Workbook(write_only=True)
    ws = wb.create_sheet(sheet)
    ws.freeze_panes = "A2"
    ws.append([_text_cell(ws, h, bold=True) for h in report.header])
    for cells, error in report.rows:
        ws.append([_text_cell(ws, c) for c in [*cells, error]])
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def to_csv(report: ErrorReport) -> bytes:
    buf = io.StringIO(newline="")
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(report.header)
    for cells, error in report.rows:
        writer.writerow([*cells, error])
    return buf.getvalue().encode("utf-8-sig")
