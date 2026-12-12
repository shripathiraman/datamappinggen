# ADR-0002: Nested field data model

- Status: Accepted
- Date: 2026-12-12
- Deciders: Shripathi

## Context
API payloads, messages and JSON columns contain nested objects and arrays (`order.items[].sku`). Mappings must point at leaf fields, the UI must show a tree, and lineage must work across flows that reuse the same catalogue field. Relational columns are the flat special case.

## Decision
Store every field, flat or nested, in one `field` table using **both** a materialised path string and an adjacency link:

| Column | Purpose |
|--------|---------|
| `dataset_id` | Owning dataset |
| `name` | Last segment, e.g. `sku` |
| `path` | Full path, e.g. `order.items[].sku`; unique per dataset |
| `parent_field_id` | Link to `order.items[]`; null for top level |
| `is_array` | True for segments ending in `[]` |
| `data_type`, `length`, `precision`, `scale`, `nullable`, `is_key`, `description`, `example` | Attributes |

Rules:
- Path grammar: segments separated by `.`; a segment may end with `[]`; segment chars `[A-Za-z0-9_$-]` or a quoted string. Validated server-side.
- Creating a path creates any missing ancestors.
- Renaming a field rewrites the `path` of all descendants in one transaction.
- Mappings reference `field.id`, never the path string, so renames do not break mappings.
- Index: unique `(dataset_id, path)`, trigram index on `path` and `name` for search.

## Consequences
- + Tree rendering uses `parent_field_id`; search and import matching use `path`; both are cheap.
- + Flat DB columns are just top-level fields; one model for all node types.
- − Path and parent can drift if written outside the service layer; all writes go through one domain service, and a DB check test verifies consistency.
- − Deep renames touch many rows (acceptable at MVP1 scale).

## Alternatives considered
- **Path only:** simple, but tree queries need string parsing and parents do not exist as rows to carry type/description.
- **Adjacency only:** natural tree, but search and import matching need recursive queries.
- **JSONB schema per dataset:** compact, but mappings cannot reference fields by stable id and lineage joins get hard.
