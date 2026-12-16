# ADR-0006: Project-Scoped Reusable Transformation Rules, Lookups, and Versioning

- **Status:** Accepted
- **Date:** 2026-12-16
- **Deciders:** Shripathi
- **Milestone:** MVP2

## Context

In MVP1, transformation rules (`concat`, `lookup`, `constant`, `expression`) are stored as inline strings per `Mapping` row. Across enterprise projects, Business Analysts repeatedly write identical standardization formulas and reference-table lookups. Editing an inline rule across dozens of mappings is error-prone, and unversioned edits risk silently invalidating approved specifications.

## Decision

1. **First-Class `MappingRule` Entity (`backend/src/rules/`):**
   - Models reusable field transformations (`calculate`, `concat`, `constant`, `expression`, `split`) and reusable lookup definitions (`lookup`).
   - **Project-Scoped by Default (`scope = 'project' | 'global'`):**
     - Every new reusable rule belongs to a single `project_id` (`scope = 'project'`).
     - Uniqueness is enforced on `(project_id, name)` for project rules and `(name)` for global rules.
     - Only an `admin` (or project owner under `US-903`) can **Promote to Global**, transitioning `scope` to `'global'` (with conflict check) so all projects can consume it.
2. **Structured Reusable Lookup Definitions:**
   - When `rule_type = 'lookup'`, `rule_spec` (`JSONB`) captures structured lookup metadata in addition to a human-readable `summary`:
     - `reference_dataset_id`: UUID pointing to a `Dataset` in the shared Catalogue (ensuring automatic Impact Analysis when the reference table changes).
     - `match_key_field_id`: UUID of the key field in the reference dataset.
     - `return_field_id`: UUID of the output field in the reference dataset.
     - `default_value`: Optional fallback literal when no match is found.
3. **Immutable Rule Versioning (`MappingRuleVersion`):**
   - Each rule maintains a header (`MappingRule`) and immutable published versions (`MappingRuleVersion`: `version` `1, 2, ...`, `status`: `draft | published | deprecated`, `rule_spec`, `summary`, `input_signature`, `output_signature`).
   - `Mapping` records reference a specific `rule_version_id` (plus optional `rule_output_key` for multi-output `split` rules).
   - Publishing `v2` does **not** mutate existing mappings pinned to `v1`; instead, the Mapping Grid surfaces a non-blocking `"v2 available"` indicator allowing controlled opt-in upgrades.
4. **Dependency & Impact Graph Integration:**
   - `UsedIn` (`US-205`) and `ImpactReport` (`US-703`) traverse `MappingRuleVersion` references and `reference_dataset_id` lookup dependencies, blocking deletion (`409`) of any rule version or reference dataset actively used by mappings.

## Consequences

- **Positive:** Teams standardize business logic and reference lookups within a project without polluting the global namespace, while promoting battle-tested rules enterprise-wide.
- **Positive:** Pinned versions guarantee auditability and change control (`E10`) without breaking existing specs.
- **Negative:** Requires a dedicated Rules Library UI and version-diff preview in the Rule & Lineage Inspector.
