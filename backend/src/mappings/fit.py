"""US-404: does a source field fit its target? Warnings only, never a reason to refuse a save
(PRD FR-15).

``data_type`` is free text in the catalogue, so this reads it loosely: lower case, an optional
size in brackets (``varchar(50)``, ``decimal(10,2)``), and a table of common names from SQL
databases, JSON Schema and programming languages. A type it doesn't know gives no warning:
a missed warning costs less than one that cries wolf on every row.
"""

import re
import uuid
from dataclasses import dataclass
from enum import StrEnum

from src.mappings.constants import TransformType


class Family(StrEnum):
    STRING = "string"
    INTEGER = "integer"
    DECIMAL = "decimal"
    FLOAT = "float"
    BOOLEAN = "boolean"
    DATE = "date"
    DATETIME = "datetime"
    TIME = "time"
    BINARY = "binary"
    UUID = "uuid"
    OBJECT = "object"


_FAMILIES: dict[Family, tuple[str, ...]] = {
    Family.STRING: (
        "varchar",
        "char",
        "character",
        "character varying",
        "nvarchar",
        "nchar",
        "varchar2",
        "nvarchar2",
        "text",
        "ntext",
        "tinytext",
        "mediumtext",
        "longtext",
        "citext",
        "clob",
        "nclob",
        "string",
        "str",
    ),
    Family.INTEGER: (
        "tinyint",
        "smallint",
        "int2",
        "short",
        "mediumint",
        "int",
        "integer",
        "int4",
        "serial",
        "bigint",
        "int8",
        "long",
        "bigserial",
        "smallserial",
    ),
    Family.DECIMAL: ("decimal", "numeric", "number", "money", "smallmoney", "dec"),
    Family.FLOAT: ("float", "float4", "float8", "real", "double", "double precision"),
    Family.BOOLEAN: ("bool", "boolean", "bit"),
    Family.DATE: ("date",),
    Family.DATETIME: (
        "datetime",
        "datetime2",
        "smalldatetime",
        "datetimeoffset",
        "timestamp",
        "timestamptz",
        "timestamp with time zone",
        "timestamp without time zone",
        "date-time",
    ),
    Family.TIME: ("time", "timetz", "time with time zone", "time without time zone"),
    Family.BINARY: (
        "binary",
        "varbinary",
        "blob",
        "tinyblob",
        "mediumblob",
        "longblob",
        "bytea",
        "bytes",
        "image",
        "raw",
    ),
    Family.UUID: ("uuid", "uniqueidentifier", "guid"),
    Family.OBJECT: ("object", "struct", "record", "map", "json", "jsonb", "array"),
}
_FAMILY_OF = {name: fam for fam, names in _FAMILIES.items() for name in names}

# Bytes an integer type holds, to spot a bigint going into an int.
_INT_SIZE = {
    "tinyint": 1, "smallint": 2, "int2": 2, "short": 2, "smallserial": 2, "mediumint": 3,
    "int": 4, "integer": 4, "int4": 4, "serial": 4,
    "bigint": 8, "int8": 8, "long": 8, "bigserial": 8,
}  # fmt: skip

# Direct mappings across families that lose nothing. Same family is always fine (sizes are
# checked apart), and anything can be written as text.
_SAFE = {
    (Family.INTEGER, Family.DECIMAL),
    (Family.INTEGER, Family.FLOAT),
    (Family.DECIMAL, Family.FLOAT),
    (Family.FLOAT, Family.DECIMAL),
    (Family.BOOLEAN, Family.INTEGER),
    (Family.DATE, Family.DATETIME),
}

_TYPE_RE = re.compile(r"^\s*([a-z][a-z0-9 _-]*?)\s*(?:\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\))?\s*$")


@dataclass(frozen=True)
class FieldType:
    """What a field's type says about the values it holds, as far as we can tell."""

    label: str  # as the catalogue shows it, e.g. "varchar(50)"
    family: Family | None
    base: str
    length: int | None  # characters or bytes, for strings and binaries
    precision: int | None  # digits, for decimals
    scale: int | None


def read_type(
    data_type: str, length: int | None, precision: int | None = None, scale: int | None = None
) -> FieldType:
    """Reads a catalogue field's type. The length, precision and scale columns win over a size
    written into the type itself (``varchar(50)``), which counts only where they are empty."""
    raw = data_type.strip()
    m = _TYPE_RE.match(raw.lower())
    base = m.group(1) if m else raw.lower()
    family = _FAMILY_OF.get(base)
    first = int(m.group(2)) if m and m.group(2) else None
    second = int(m.group(3)) if m and m.group(3) else None
    sized = family in (Family.STRING, Family.BINARY)
    if family == Family.DECIMAL:
        precision = precision if precision is not None else (first if first is not None else length)
        scale = scale if scale is not None else second
    if m and m.group(2):
        label = raw
    elif family == Family.DECIMAL and precision is not None:
        label = f"{raw}({precision},{scale or 0})"
    elif length is not None and family != Family.DECIMAL:
        label = f"{raw}({length})"
    else:
        label = raw
    return FieldType(
        label=label,
        family=family,
        base=base,
        length=(length if length is not None else first) if sized else None,
        precision=precision if family == Family.DECIMAL else None,
        scale=(scale or 0) if family == Family.DECIMAL and precision is not None else None,
    )


class WarningKind(StrEnum):
    TYPE = "type"
    LENGTH = "length"
    MISSING_IN_SOURCE = "missing_in_source"


@dataclass(frozen=True)
class FitWarning:
    kind: WarningKind
    message: str
    source_field_id: uuid.UUID | None


def _type_warning(src: FieldType, dst: FieldType) -> str | None:
    if src.family is None or dst.family is None or src.family == dst.family:
        return None
    if dst.family == Family.STRING or (src.family, dst.family) in _SAFE:
        return None
    if dst.family == Family.INTEGER and src.family in (Family.DECIMAL, Family.FLOAT):
        if src.family == Family.DECIMAL and src.scale == 0:
            return None
        return f"{src.label} → {dst.label}: the fraction is lost"
    if src.family == Family.DATETIME and dst.family == Family.DATE:
        return f"{src.label} → {dst.label}: the time of day is lost"
    return f"{src.label} → {dst.label}: the types differ, so a direct copy may fail"


# Whole digits of the largest signed value of an integer type of N bytes.
_INT_DIGITS = {1: 3, 2: 5, 3: 7, 4: 10, 8: 19}


def _size_warning(src: FieldType, dst: FieldType) -> str | None:
    if src.family == Family.FLOAT and dst.family == Family.DECIMAL:
        if dst.precision is not None:
            return f"{src.label} → {dst.label}: values may overflow or be rounded"
        return None
    if src.family == Family.DECIMAL and dst.family == Family.INTEGER:
        # A scale-zero decimal has no fractional loss, but its precision may exceed the target.
        size = _INT_SIZE.get(dst.base)
        whole_digits = src.precision - (src.scale or 0) if src.precision is not None else None
        if size and whole_digits is not None and whole_digits > _INT_DIGITS[size]:
            return f"{src.label} → {dst.label}: large values overflow"
        return None
    if src.family == Family.INTEGER and dst.family == Family.DECIMAL:
        # An integer fits a decimal only if the decimal has room for all its whole digits.
        size = _INT_SIZE.get(src.base)
        if size and dst.precision is not None:
            if _INT_DIGITS[size] > dst.precision - (dst.scale or 0):
                return f"{src.label} → {dst.label}: large values overflow"
        return None
    if src.family != dst.family:
        # Numbers and dates written as text have no length we can compare.
        return None
    if src.length is not None and dst.length is not None and src.length > dst.length:
        return f"{src.label} → {dst.label}: values longer than {dst.length} are cut"
    if src.family == Family.INTEGER:
        s, d = _INT_SIZE.get(src.base), _INT_SIZE.get(dst.base)
        if s and d and s > d:
            return f"{src.label} → {dst.label}: large values overflow"
    if src.precision is not None and dst.precision is not None:
        whole_src = src.precision - (src.scale or 0)
        whole_dst = dst.precision - (dst.scale or 0)
        if whole_src > whole_dst:
            return f"{src.label} → {dst.label}: large values overflow"
        if (src.scale or 0) > (dst.scale or 0):
            return f"{src.label} → {dst.label}: decimals are rounded to {dst.scale or 0} places"
    return None


def mapping_warnings(
    transform_type: TransformType, target: FieldType, sources: list[tuple[uuid.UUID, FieldType]]
) -> list[FitWarning]:
    """AC1/AC2: the warnings of one mapping. Only ``direct`` copies a value as it is, so only it
    gets type warnings; a concat's result is text, so it is checked against the target's length
    (the sum of its sources' lengths, a lower bound since the rule may add separators). Other
    types say in their rule how the value is made, which we can't read."""
    out: list[FitWarning] = []
    if transform_type == TransformType.DIRECT:
        for source_id, src in sources:
            if msg := _type_warning(src, target):
                out.append(FitWarning(WarningKind.TYPE, msg, source_id))
            elif msg := _size_warning(src, target):
                out.append(FitWarning(WarningKind.LENGTH, msg, source_id))
    elif transform_type == TransformType.CONCAT and target.length is not None:
        if target.family == Family.STRING:
            lengths = [src.length for _, src in sources]
            if lengths and all(n is not None for n in lengths):
                total = sum(n for n in lengths if n is not None)
                if total > target.length:
                    out.append(
                        FitWarning(
                            WarningKind.LENGTH,
                            f"the sources add up to {total} characters, more than "
                            f"{target.label} holds",
                            None,
                        )
                    )
    return out
