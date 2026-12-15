"""Read an uploaded Excel or CSV file into header + text rows (E5).

Every cell comes back as text, as templates.py requires: the template formats Excel columns
as text, but people paste into other files too, so numbers and booleans typed into a
non-text cell are turned back into the text they showed (10, not 10.0; yes/no for TRUE/FALSE).
"""

import csv
import io
import zipfile
from dataclasses import dataclass
from datetime import date, datetime, time

from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException

from src.imports.exceptions import ImportFileInvalid

MAX_BYTES = 5 * 1024 * 1024
MAX_ROWS = 5000
MAX_COLUMNS = 50

_ZIP = b"PK\x03\x04"
_OLE = b"\xd0\xcf\x11\xe0"  # legacy .xls


@dataclass(frozen=True)
class Table:
    header: list[str]
    # (row number as the spreadsheet shows it, cells); the header is row 1.
    rows: list[tuple[int, list[str]]]


def read_table(body: bytes, sheet: str) -> Table:
    if not body.strip():
        raise ImportFileInvalid("The file is empty.")
    if body.startswith(_OLE):
        raise ImportFileInvalid(
            "This is an old .xls workbook. Save it as Excel Workbook (.xlsx) or CSV UTF-8."
        )
    if body.startswith(_ZIP):
        return _read_xlsx(body, sheet)
    return _read_csv(body)


def _text(v: object) -> str:
    if v is None:
        return ""
    if isinstance(v, bool):
        return "yes" if v else "no"
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    if isinstance(v, datetime):
        return v.date().isoformat() if v.time() == time(0) else v.isoformat(sep=" ")
    if isinstance(v, date | time):
        return v.isoformat()
    return str(v)


def _read_xlsx(body: bytes, sheet: str) -> Table:
    try:
        wb = load_workbook(io.BytesIO(body), read_only=True, data_only=True)
    except (InvalidFileException, zipfile.BadZipFile, KeyError, ValueError, OSError) as e:
        raise ImportFileInvalid(
            "This file couldn't be read as an Excel workbook. Save it as .xlsx or CSV UTF-8."
        ) from e
    try:
        names = wb.sheetnames
        # The template's data sheet; otherwise the first sheet that isn't the guide.
        name = sheet if sheet in names else next((n for n in names if n != "README"), None)
        if name is None:
            raise ImportFileInvalid(f"The workbook has no {sheet} sheet.")
        it = wb[name].iter_rows(values_only=True, max_col=MAX_COLUMNS + 1)
        lines = ((number, [_text(v) for v in values]) for number, values in enumerate(it, start=1))
        return _table(lines)
    finally:
        wb.close()


def _read_csv(body: bytes) -> Table:
    try:
        text = body.decode("utf-8-sig")
    except UnicodeDecodeError as e:
        raise ImportFileInvalid(
            "This file isn't UTF-8 text. In Excel use Save As, then CSV UTF-8, "
            "or upload the .xlsx file."
        ) from e
    first = text.split("\n", 1)[0]
    # Excel in many European locales saves CSV with ; instead of a comma.
    delimiter = max((",", ";", "\t"), key=first.count)
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True)
    try:
        return _table((reader.line_num, cells) for cells in reader)
    except csv.Error as e:
        raise ImportFileInvalid(
            f"Line {reader.line_num} of the CSV file can't be read: {e}."
        ) from e


def _table(lines) -> Table:
    header: list[str] | None = None
    rows: list[tuple[int, list[str]]] = []
    for number, cells in lines:
        if header is None:
            if not any(c.strip() for c in cells):
                continue  # blank lines above the header
            while cells and not cells[-1].strip():
                cells = cells[:-1]
            if len(cells) > MAX_COLUMNS:
                raise ImportFileInvalid(f"The header has more than {MAX_COLUMNS} columns.")
            header = [c.strip().lower() for c in cells]
            continue
        if not any(c.strip() for c in cells):
            continue
        if len(rows) >= MAX_ROWS:
            raise ImportFileInvalid(
                f"The file has more than {MAX_ROWS} rows. Split it into smaller files."
            )
        rows.append((number, cells))
    if header is None:
        raise ImportFileInvalid("The file has no header row.")
    return Table(header=header, rows=rows)
