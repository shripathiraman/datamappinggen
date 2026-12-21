"""Read an uploaded Excel or CSV file into header + text rows (E5).

Every cell comes back as text, as templates.py requires: the template formats Excel columns
as text, but people paste into other files too, so numbers and booleans typed into a
non-text cell are turned back into the text they showed (10, not 10.0; yes/no for TRUE/FALSE).
"""

import asyncio
import csv
import io
import zipfile
from collections.abc import Awaitable, Callable, Iterable, Iterator
from dataclasses import dataclass
from datetime import date, datetime, time
from typing import Literal

from openpyxl import load_workbook

from src.imports.exceptions import ImportFileInvalid

# US-504 raised these from 5 MB / 5,000 rows: files over BACKGROUND_ROWS rows are why imports
# run as background jobs with progress (imports/jobs.py).
MAX_BYTES = 20 * 1024 * 1024
MAX_ROWS = 50_000
BACKGROUND_ROWS = 10_000
MAX_COLUMNS = 50
# An .xlsx is a zip; refuse one that would unpack to more than this (zip bombs). Sheet XML
# packs 10 to 15 times smaller, so a 20 MB workbook can honestly unpack to a few hundred MB.
MAX_UNZIPPED = 300 * 1024 * 1024

_ZIP = b"PK\x03\x04"
_OLE = b"\xd0\xcf\x11\xe0"  # legacy .xls


@dataclass(frozen=True)
class Row:
    number: int  # as the spreadsheet shows it; the header is row 1
    cells: list[str]
    # Columns whose Excel cell held a decimal number rather than text, so the text shown
    # may not be what was typed (2.10 is stored as 2.1).
    decimal_cells: frozenset[int] = frozenset()


@dataclass(frozen=True)
class Table:
    header: list[str]
    rows: list[Row]


@dataclass(frozen=True)
class InspectResult:
    format: Literal["xlsx", "csv"]
    sheets: list[str]
    sheet: str
    header_row: int
    headers: list[str]
    sample_rows: list[list[str]]


# Told how many rows an importer has checked so far (US-504 progress).
OnRow = Callable[[int], Awaitable[None]]
# How often an importer hands the event loop back while checking rows. Rows whose system,
# dataset and fields are cached touch no database, so a long file would otherwise hold the
# loop (and every other request, including the progress poll) until it finished.
_YIELD_EVERY = 200


async def report_row(on_row: OnRow | None, done: int) -> None:
    if on_row is not None:
        await on_row(done)
    if done % _YIELD_EVERY == 0:
        await asyncio.sleep(0)


def file_format(body: bytes) -> Literal["xlsx", "csv"]:
    """What read_table reads the upload as (an .xlsx is a zip; anything else is CSV)."""
    return "xlsx" if body.startswith(_ZIP) else "csv"


def read_table(body: bytes, sheet: str, header_row: int | None = None) -> Table:
    if not body.strip():
        raise ImportFileInvalid("The file is empty.")
    if body.startswith(_OLE):
        raise ImportFileInvalid(
            "This is an old .xls workbook. Save it as Excel Workbook (.xlsx) or CSV UTF-8."
        )
    if header_row is not None and header_row < 1:
        raise ImportFileInvalid("Header row must be 1 or greater.")
    if body.startswith(_ZIP):
        return _read_xlsx(body, sheet, header_row)
    return _read_csv(body, header_row)


def inspect_table(
    body: bytes,
    default_sheet: str,
    sheet: str | None = None,
    header_row: int = 1,
    sample_limit: int = 3,
) -> InspectResult:
    """US-1801: inspect sheets, headers at ``header_row`` (1-based), and sample data rows."""
    if not body.strip():
        raise ImportFileInvalid("The file is empty.")
    if body.startswith(_OLE):
        raise ImportFileInvalid(
            "This is an old .xls workbook. Save it as Excel Workbook (.xlsx) or CSV UTF-8."
        )
    if header_row < 1:
        raise ImportFileInvalid("Header row must be 1 or greater.")
    if body.startswith(_ZIP):
        return _inspect_xlsx(body, default_sheet, sheet, header_row, sample_limit)
    return _inspect_csv(body, header_row, sample_limit)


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


_NOT_EXCEL = "This file couldn't be read as an Excel workbook. Save it as .xlsx or CSV UTF-8."


def _check_unzipped_size(body: bytes) -> None:
    """openpyxl reads some parts (shared strings) whole, so a small zip that unpacks to
    gigabytes would exhaust memory. Refuse it from the zip directory before parsing."""
    try:
        with zipfile.ZipFile(io.BytesIO(body)) as z:
            total = sum(i.file_size for i in z.infolist())
    except (zipfile.BadZipFile, OSError, ValueError) as e:
        raise ImportFileInvalid(_NOT_EXCEL) from e
    if total > MAX_UNZIPPED:
        raise ImportFileInvalid(
            f"This workbook unpacks to more than {MAX_UNZIPPED // (1024 * 1024)} MB. "
            "Split it into smaller files."
        )


def _xlsx_rows(ws) -> Iterator[Row]:
    it = ws.iter_rows(values_only=True, max_col=MAX_COLUMNS + 1)
    for number, values in enumerate(it, start=1):
        decimals = frozenset(
            i for i, v in enumerate(values) if isinstance(v, float) and not v.is_integer()
        )
        yield Row(number, [_text(v) for v in values], decimals)


def _read_xlsx(body: bytes, sheet: str, header_row: int | None = None) -> Table:
    _check_unzipped_size(body)
    try:
        wb = load_workbook(io.BytesIO(body), read_only=True, data_only=True)
    except Exception as e:  # openpyxl raises many types for files it can't parse
        raise ImportFileInvalid(_NOT_EXCEL) from e
    try:
        names = wb.sheetnames
        # The requested/template data sheet; otherwise the first sheet that isn't the guide.
        name = sheet if sheet in names else next((n for n in names if n != "README"), None)
        if name is None:
            raise ImportFileInvalid(f"The workbook has no {sheet} sheet.")
        ws = wb[name]
        if not hasattr(ws, "iter_rows"):  # a chart sheet
            raise ImportFileInvalid(f'Sheet "{name}" is a chart, not a table of rows.')
        return _table(_xlsx_rows(ws), header_row=header_row)
    except ImportFileInvalid:
        raise
    except Exception as e:  # broken sheet XML surfaces as many different exception types
        raise ImportFileInvalid(_NOT_EXCEL) from e
    finally:
        wb.close()


def _inspect_xlsx(
    body: bytes,
    default_sheet: str,
    sheet: str | None,
    header_row: int,
    sample_limit: int,
) -> InspectResult:
    _check_unzipped_size(body)
    try:
        wb = load_workbook(io.BytesIO(body), read_only=True, data_only=True)
    except Exception as e:
        raise ImportFileInvalid(_NOT_EXCEL) from e
    try:
        names = list(wb.sheetnames)
        if sheet is not None:
            if sheet not in names:
                raise ImportFileInvalid(f'The workbook has no sheet named "{sheet}".')
            name = sheet
        else:
            name = (
                default_sheet
                if default_sheet in names
                else next((n for n in names if n != "README"), names[0] if names else None)
            )
        if name is None:
            raise ImportFileInvalid("The workbook has no readable sheets.")
        ws = wb[name]
        if not hasattr(ws, "iter_rows"):
            raise ImportFileInvalid(f'Sheet "{name}" is a chart, not a table of rows.')
        headers, samples = _extract_inspect(_xlsx_rows(ws), header_row, sample_limit)
        return InspectResult(
            format="xlsx",
            sheets=names,
            sheet=name,
            header_row=header_row,
            headers=headers,
            sample_rows=samples,
        )
    except ImportFileInvalid:
        raise
    except Exception as e:
        raise ImportFileInvalid(_NOT_EXCEL) from e
    finally:
        wb.close()


def _read_csv(body: bytes, header_row: int | None = None) -> Table:
    try:
        text = body.decode("utf-8-sig")
    except UnicodeDecodeError as e:
        raise ImportFileInvalid(
            "This file isn't UTF-8 text. In Excel use Save As, then CSV UTF-8, "
            "or upload the .xlsx file."
        ) from e
    first = next((line for line in text.splitlines() if line.strip()), "")
    # Excel in many European locales saves CSV with ; instead of a comma.
    delimiter = max((",", ";", "\t"), key=first.count)
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True)
    try:
        return _table((Row(reader.line_num, cells) for cells in reader), header_row=header_row)
    except csv.Error as e:
        raise ImportFileInvalid(
            f"Line {reader.line_num} of the CSV file can't be read: {e}."
        ) from e


def _inspect_csv(body: bytes, header_row: int, sample_limit: int) -> InspectResult:
    try:
        text = body.decode("utf-8-sig")
    except UnicodeDecodeError as e:
        raise ImportFileInvalid(
            "This file isn't UTF-8 text. In Excel use Save As, then CSV UTF-8, "
            "or upload the .xlsx file."
        ) from e
    first = next((line for line in text.splitlines() if line.strip()), "")
    delimiter = max((",", ";", "\t"), key=first.count)
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True)
    try:
        headers, samples = _extract_inspect(
            (Row(reader.line_num, cells) for cells in reader), header_row, sample_limit
        )
    except csv.Error as e:
        raise ImportFileInvalid(
            f"Line {reader.line_num} of the CSV file can't be read: {e}."
        ) from e
    return InspectResult(
        format="csv",
        sheets=["CSV"],
        sheet="CSV",
        header_row=header_row,
        headers=headers,
        sample_rows=samples,
    )


def _extract_inspect(
    lines: Iterable[Row], header_row: int, sample_limit: int
) -> tuple[list[str], list[list[str]]]:
    headers: list[str] | None = None
    samples: list[list[str]] = []
    for line in lines:
        if line.number < header_row:
            continue
        if headers is None:
            if line.number > header_row:
                break
            cells = list(line.cells)
            while cells and not cells[-1].strip():
                cells.pop()
            if len(cells) > MAX_COLUMNS:
                raise ImportFileInvalid(f"The header has more than {MAX_COLUMNS} columns.")
            if not any(c.strip() for c in cells):
                raise ImportFileInvalid(f"Row {header_row} is empty and has no column headers.")
            headers = [c.strip() for c in cells]
            continue
        if not any(c.strip() for c in line.cells):
            continue
        samples.append([line.cells[i] if i < len(line.cells) else "" for i in range(len(headers))])
        if len(samples) >= sample_limit:
            break
    if headers is None:
        raise ImportFileInvalid(f"Row {header_row} could not be found in the file.")
    return headers, samples


def _table(lines: Iterable[Row], header_row: int | None = None) -> Table:
    header: list[str] | None = None
    rows: list[Row] = []
    for line in lines:
        if header_row is not None and line.number < header_row:
            continue
        cells = line.cells
        if header is None:
            if header_row is not None and line.number > header_row:
                break
            if not any(c.strip() for c in cells):
                if header_row is not None:
                    raise ImportFileInvalid(f"Row {header_row} is empty and has no column headers.")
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
        rows.append(line)
    if header is None:
        if header_row is not None:
            raise ImportFileInvalid(f"Row {header_row} could not be found in the file.")
        raise ImportFileInvalid("The file has no header row.")
    return Table(header=header, rows=rows)
