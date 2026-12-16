"""Shared discovery data structures and helpers."""

from collections import defaultdict
from dataclasses import dataclass

from src.discovery.schemas import DiscoveredSchema, DiscoveredTable

READ_ONLY_WARNING = (
    "This account has write privileges. Use a read-only database account for schema discovery."
)


@dataclass(frozen=True)
class DiscoveredColumn:
    table_schema: str
    table_name: str
    name: str
    data_type: str
    length: int | None
    precision: int | None
    scale: int | None
    nullable: bool
    is_key: bool


def group_tables(rows: list[tuple[str, str, str]]) -> list[DiscoveredSchema]:
    """Group ``(schema_name, table_name, kind)`` rows into ``DiscoveredSchema`` objects."""
    by_schema: dict[str, list[DiscoveredTable]] = defaultdict(list)
    for schema_name, table_name, kind in rows:
        t_kind = "view" if kind == "view" else "table"
        by_schema[schema_name].append(
            DiscoveredTable(schema_name=schema_name, name=table_name, kind=t_kind)
        )
    return [
        DiscoveredSchema(schema_name=schema_name, tables=tables)
        for schema_name, tables in by_schema.items()
    ]
