"""US-501: the Excel and CSV templates people fill in offline for bulk import (E5).

The column lists below are the file contract for the whole epic: US-502 (field import) and
US-503 (mapping import) read these columns, and US-801/802 exports write them, so a file
that comes out can go back in. Change a column here and every one of those changes with it.

Importers must read every cell as text: the Excel template formats all columns as text (so
007 stays 007 and paths don't become dates), which means length/precision/scale arrive as
strings such as "10" and must be parsed as whole numbers. CSV files start with a UTF-8 BOM.
"""

import csv
import io
from dataclasses import dataclass
from enum import StrEnum

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

from src.catalogue.constants import DatasetKind, SystemKind
from src.mappings.constants import TransformType

YES_NO = ("yes", "no")
# The Excel dropdowns cover every row of the sheet (Excel's maximum).
_LAST_ROW = 1_048_576
README_SHEET = "README"
# US-504: the column the error report adds after the file's own columns. Importers ignore it,
# so a fixed report can be uploaded as it is.
ERROR_COLUMN = "error"
SENSITIVE_COLUMN = "sensitive"
BUSINESS_NAME_COLUMN = "business_name"
REUSABLE_RULE_COLUMN = "reusable_rule"


class TemplateKind(StrEnum):
    FIELDS = "fields"
    MAPPINGS = "mappings"


@dataclass(frozen=True)
class Column:
    name: str
    required: bool
    description: str
    example: str
    choices: tuple[str, ...] = ()


@dataclass(frozen=True)
class Template:
    kind: TemplateKind
    title: str
    sheet: str
    summary: str
    columns: tuple[Column, ...]
    # Columns that exports add for readers and imports accept but ignore (US-2201).
    export_only: tuple[str, ...] = ()

    @property
    def filename_stem(self) -> str:
        return f"dmg-{self.kind.value}-template"


def _values(enum: type[StrEnum]) -> tuple[str, ...]:
    return tuple(e.value for e in enum)


FIELDS = Template(
    kind=TemplateKind.FIELDS,
    title="Catalogue fields",
    sheet="Fields",
    summary=(
        "One row per field. A row whose system, dataset and path already exist updates that "
        "field. Nested fields use a full path such as order.items[].sku; missing parents are "
        "created for you."
    ),
    columns=(
        Column(
            "system",
            True,
            "Name of the system the field belongs to. Matched ignoring case.",
            "CRM",
        ),
        Column(
            "system_kind",
            False,
            "Kind of system. Only used when the import creates a missing system.",
            SystemKind.API.value,
            _values(SystemKind),
        ),
        Column(
            "dataset",
            True,
            "Name of the table, view, endpoint, screen, file or message. Matched ignoring case.",
            "GET /customers/{id}",
        ),
        Column(
            "dataset_kind",
            False,
            "Kind of dataset. Only used when the import creates a missing dataset.",
            DatasetKind.API_ENDPOINT.value,
            _values(DatasetKind),
        ),
        Column(
            "path",
            True,
            "Field name, or full path for nested JSON: names joined by a dot, [] after an "
            'array, and "double quotes" around a name with spaces or other characters.',
            "customer.addresses[].postcode",
        ),
        Column(
            "data_type",
            True,
            "Data type as the source system names it, for example varchar, int, string.",
            "string",
        ),
        Column("length", False, "Maximum length, as a whole number.", "10"),
        Column("precision", False, "Total digits for decimals, as a whole number.", ""),
        Column("scale", False, "Digits after the decimal point, as a whole number.", ""),
        Column(
            "nullable", False, "Whether the field may be empty. Empty means yes.", "yes", YES_NO
        ),
        Column(
            "is_key", False, "Whether the field is (part of) a key. Empty means no.", "no", YES_NO
        ),
        Column(
            "sensitive",
            False,
            "Whether the field holds personal or sensitive data (PII). Empty means no; "
            "leave the column out to keep what is saved.",
            "no",
            YES_NO,
        ),
        Column(
            BUSINESS_NAME_COLUMN,
            False,
            "The name business people use. Leave the column out to keep what is saved.",
            "Customer postcode",
        ),
        Column(
            "description",
            False,
            "What the field holds, in plain words.",
            "Postcode of each customer address",
        ),
        Column("example", False, "A typical value.", "SW1A 1AA"),
        Column(
            "allowed_values",
            False,
            "The values or codes the field may hold. Leave the column out to keep what is saved.",
            "",
        ),
    ),
)

MAPPINGS = Template(
    kind=TemplateKind.MAPPINGS,
    title="Mappings for one hop",
    sheet="Mappings",
    summary=(
        "One row per target field of the hop you import into. Paths refer to fields of the "
        "hop's source and target datasets."
    ),
    columns=(
        Column(
            "source_paths",
            False,
            "Source field path, or several separated by ; in the order they are used. "
            "A ; inside a quoted name is not a separator. Leave empty for constant and "
            "not_needed.",
            "customer.first_name; customer.last_name",
        ),
        Column(
            "target_path",
            True,
            "Path of the target field this row fills.",
            "full_name",
        ),
        Column(
            "transform_type",
            False,
            "How the target is derived. Empty means direct.",
            TransformType.CONCAT.value,
            _values(TransformType),
        ),
        Column(
            "rule",
            False,
            "How to derive the target in words. Required for every type except direct; "
            "for not_needed it is the reason.",
            "First name, a space, then last name",
        ),
        Column("note", False, "Free note for the team.", ""),
        Column(
            "open_question",
            False,
            "Set to yes to add a new open question on the row (using the note as text). "
            "Empty or no never closes or deletes existing questions.",
            "no",
            YES_NO,
        ),
    ),
    # The name of the reusable rule the row uses (US-1701), the target's business name, and "yes"
    # when the target or any source holds personal or sensitive data. Read-only:
    # importing them back changes nothing.
    export_only=(REUSABLE_RULE_COLUMN, BUSINESS_NAME_COLUMN, SENSITIVE_COLUMN),
)

TEMPLATES: dict[TemplateKind, Template] = {t.kind: t for t in (FIELDS, MAPPINGS)}


def to_csv(template: Template) -> bytes:
    """Header plus example row. UTF-8 with a BOM so Excel opens non-ASCII text correctly;
    the importer must accept the BOM."""
    buf = io.StringIO(newline="")
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow([c.name for c in template.columns])
    writer.writerow([c.example for c in template.columns])
    return buf.getvalue().encode("utf-8-sig")


def to_xlsx(template: Template) -> bytes:
    wb = Workbook()
    data = wb.worksheets[0]
    data.title = template.sheet
    data.append([c.name for c in template.columns])
    data.append([c.example for c in template.columns])
    data.freeze_panes = "A2"
    for cell in data[1]:
        cell.font = Font(bold=True)
    for i, column in enumerate(template.columns, start=1):
        letter = get_column_letter(i)
        data.column_dimensions[letter].width = max(14, min(40, len(column.example) + 4))
        if column.choices:
            # Dropdown of the allowed values; Excel still lets people leave it empty.
            dv = DataValidation(
                type="list",
                formula1='"' + ",".join(column.choices) + '"',
                allow_blank=True,
                showErrorMessage=True,
                errorTitle=f"Not a valid {column.name}",
                error="Pick one of: " + ", ".join(column.choices),
            )
            dv.add(f"{letter}2:{letter}{_LAST_ROW}")
            data.add_data_validation(dv)
        # Text format for the whole column, so Excel doesn't turn 007 into 7 or a value
        # into a date when people type their own rows.
        data.column_dimensions[letter].number_format = "@"
        data.cell(row=2, column=i).number_format = "@"

    readme = wb.create_sheet(README_SHEET)
    readme.append([template.title])
    readme["A1"].font = Font(bold=True, size=14)
    readme.append([template.summary])
    readme.append(
        [
            f"Fill in the {template.sheet} sheet: keep the header row, replace the example "
            "row with your own rows. Do not rename or reorder the columns."
        ]
    )
    readme.append([])
    readme.append(["Column", "Required", "What to enter", "Allowed values", "Example"])
    header_row = readme.max_row
    for cell in readme[header_row]:
        cell.font = Font(bold=True)
    for c in template.columns:
        readme.append(
            [c.name, "yes" if c.required else "no", c.description, ", ".join(c.choices), c.example]
        )
    for letter, width in zip("ABCDE", (18, 10, 70, 40, 36), strict=True):
        readme.column_dimensions[letter].width = width
    for row in readme.iter_rows(min_row=header_row + 1):
        for cell in row:
            cell.alignment = Alignment(wrap_text=True, vertical="top")

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()
