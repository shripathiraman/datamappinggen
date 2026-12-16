# ADR-0007: Flexible Column-Mapped Imports, Reusable Import Profiles, and Modal Import UX

- **Status:** Accepted
- **Date:** 2026-12-16
- **Deciders:** Shripathi
- **Milestone:** MVP2

## Context

In MVP1 (`E5`), Excel/CSV bulk imports (`backend/src/imports/`) require fixed template column headers, and the `/import` page stacks `FieldImport` and `HopMappingImport` inline above the template reference tables. Enterprise Business Analysts frequently receive vendor or legacy extracts with non-standard headers, title banner rows, or extra columns, and the inline `/import` layout buries template documentation and commit actions below up to 1,000 preview rows.

## Decision

1. **Pre-Validation Column Mapping Step (`backend/src/imports/`):**
   - Extend the import pipeline with an inspection + column-mapping phase before preview/validation (`POST /api/imports/inspect` -> column mapping -> `POST /api/imports/preview` -> `POST /api/imports/commit`).
   - Users select the **target sheet** and **header row index** (1-based, skipping banner rows), inspect the first 3 sample data rows, and map incoming column headers onto `DataMappingGen` attributes (`fields` or `mappings`).
   - **Auto-Matching + Prompt for Remainder:** Exact matches, case/space/underscore-normalized names, and built-in synonyms (e.g., `Business Rule` -> `rule`, `Column Name` -> `path`) auto-bind immediately; only unmatched required fields or newly added headers prompt the user for confirmation (`Map` or `Ignore`).
2. **Project-Scoped Reusable Import Configurations (`ImportProfile`):**
   - Introduce `ImportProfile` (`backend/src/imports/models.py`) scoped to a `project_id` (`scope = 'project'`) by default, with an admin-only **Promote to Global** action (`scope = 'global'`), mirroring `MappingRule` governance in ADR-0006.
   - `ImportProfile` stores `import_kind` (`fields` | `mappings`), `name`, `sheet_selector`, `header_row`, `column_map` (`JSONB`), `defaults` (`JSONB`), and `options` (`JSONB`, e.g., `create_missing_entities`).
   - When a saved profile is applied to a file with header drift, matching headers auto-apply and only missing required columns or newly appeared columns surface in the quick mapping prompt.
3. **Standardized Wide Modal & Import UX (`frontend/src/pages/ImportPage.tsx`):**
   - Remove inline upload forms from `/import` and trigger `FieldImport` and `HopMappingImport` inside centered **wide (`960px`) `<Dialog>`** modals from each section's `.import-template__head .actions` bar (`Excel template`, `CSV template`, and rightmost `Import` `btn--primary`), matching `MappingGrid` and `DatasetDetailPage`.
   - Apply `data-no-dirty` to non-persisted upload/picker/option inputs so closing a modal never triggers false unsaved-changes prompts, and block accidental backdrop/Escape dismissal while `busy === "import"`.
   - Elevate `Import N rows` to a top/sticky action bar above the preview table, convert summary prose into clickable status filters (`All`, `New`, `Update`, `Unchanged`, `Skipped`, `Errors`), and enforce clear viewer read-only notices.

## Consequences

- **Positive:** Eliminates manual spreadsheet reformatting before import, lets teams reuse vendor/system extract layouts across projects, and aligns `/import` with the app's modal and accessibility standards.
- **Positive:** Reuses existing validation, 10,000+ row background job polling (`jobs.py`), and error-report downloads (`report.py`) without duplicating core import logic.
- **Negative:** Adds an `import_profiles` table/migration and requires updating Playwright E2E import specs to open the section `Import` modal before uploading files.
