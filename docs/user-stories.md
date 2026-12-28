# User stories — DataMappingGen

Each story maps to one epic and becomes one GitHub issue. Acceptance criteria (AC) are written so they can be turned directly into tests: **[API]** = pytest + httpx, **[UI]** = Playwright.

Priority: **P0** must ship in the milestone, **P1** should ship, **P2** nice to have.
Personas: BA (Priya), Engineer (Ethan), Tech lead (Maya), Admin. See [PRD](PRD.md#target-users-and-personas).

---

## E1 — Foundation & access (MVP1)
Epic issue [#2](https://github.com/shripathiraman/datamappinggen/issues/2).

### US-101 Run the app with one command — P0
Issue [#3](https://github.com/shripathiraman/datamappinggen/issues/3).
As an **engineer**, I want to start the whole app with `docker compose up` so that anyone can run it on a laptop without installing Python, Node or Postgres.
- Given a machine with Docker, when I run `docker compose up`, then `web`, `api` and `db` containers start and the login page loads on `http://localhost:8080`. [UI]
- Given a fresh volume, when the `api` starts, then Alembic migrations run automatically and the pgvector extension is enabled. [API]
- Given the app is running, when I call `GET /api/health`, then I get 200 with DB status. [API]
- Given I stop and restart the stack, then all data is still present. [API]

### US-102 Sign in and out — P0
Issue [#4](https://github.com/shripathiraman/datamappinggen/issues/4).
As a **user**, I want to sign in with a username and password so that only known people can view and change mappings.
- Given valid credentials, when I sign in, then I land on the home page and a session is created. [UI]
- Given invalid credentials, when I sign in, then I see a generic "invalid username or password" message. [UI]
- Given no session, when I call any API other than login and health, then I get 401. [API]
- Given I sign out, then my session is invalidated server-side. [API]

### US-103 Manage users — P0
Issue [#5](https://github.com/shripathiraman/datamappinggen/issues/5).
As an **admin**, I want to create, deactivate and reset users so that I control who has access.
- Given the first start, when no users exist, then an admin is created from `ADMIN_USERNAME`/`ADMIN_PASSWORD` env vars. [API]
- Given I am admin, when I create a user with role `admin`, `editor` or `viewer`, then they can sign in. [UI]
- Given I deactivate a user, then their sessions end and they cannot sign in. [API]
- Given I am an editor or viewer, when I open user management, then I get 403. [API]
- Given I am a viewer, when I call any create, update, delete, import or discovery endpoint, then I get 403, and edit controls are hidden in the UI. [API][UI]
- Given I am a viewer, then I can browse, search, view lineage and export. [UI]
- Given I am a viewer, then the menu leaves out Projects, Systems and Import. I open projects from Workspace, search and links. (BUG-231) [UI]

### US-104 Audit stamps on every record — P1
Issue [#6](https://github.com/shripathiraman/datamappinggen/issues/6).
As a **tech lead**, I want to see who created and last changed any record and when so that I know whom to ask.
- Given any system, dataset, field, flow or mapping, when it is created or updated, then created_by/at and updated_by/at are stored and shown in the detail view. [API][UI]

### US-105 CI pipeline — P0
Issue [#7](https://github.com/shripathiraman/datamappinggen/issues/7).
As an **engineer**, I want every PR to run lint, unit/API tests and Playwright smoke tests so that main stays releasable.
- Given a PR, when CI runs, then ruff, pytest (with httpx), ESLint/TypeScript check and Playwright smoke run and must pass. [CI]
- Given CI passes, then a test report and coverage summary are attached to the run. [CI]

---

## E2 — System & dataset catalogue (MVP1)
Epic issue [#9](https://github.com/shripathiraman/datamappinggen/issues/9).

### US-201 Manage systems — P0
Issue [#10](https://github.com/shripathiraman/datamappinggen/issues/10).
As a **BA**, I want to register systems (application, database, DWH, API, file) so that every flow points at a shared definition.
- Given I create a system with name and kind, then it appears in the catalogue. [UI]
- Given a system name already exists (case-insensitive), when I create another, then I get a validation error. [API]
- Given a system has datasets used in mappings, when I delete it, then deletion is blocked and the referencing flows are listed. [API]

### US-202 Manage datasets — P0
Issue [#11](https://github.com/shripathiraman/datamappinggen/issues/11).
As a **BA**, I want to add datasets (table, view, API endpoint, UI screen, file, message) to a system so that fields are grouped the way the system exposes them.
- Given a system, when I add a dataset with name, kind and physical name, then it shows under that system. [UI]
- Given a duplicate dataset name within the same system, then I get a validation error. [API]

### US-203 Manage fields — P0
Issue [#12](https://github.com/shripathiraman/datamappinggen/issues/12).
As an **engineer**, I want to add and edit fields with type, length, nullable, key and description so that mappings are precise.
- Given a dataset, when I add a field, then name, data type, length/precision, nullable, is_key, description and example are saved. [API]
- Given I start typing a field name, then existing fields in the dataset are suggested to avoid duplicates. [UI]
- Given a field is used in a mapping, when I delete it, then deletion is blocked and referencing mappings are listed (US-205). [API]

### US-204 Nested JSON fields — P0
Issue [#13](https://github.com/shripathiraman/datamappinggen/issues/13).
As an **engineer**, I want to define nested fields with a path such as `order.items[].sku` so that API payloads and JSON columns can be mapped at leaf level.
- Given I enter path `order.items[].sku`, then parent fields `order` and `order.items[]` are created if missing and linked by parent_field_id. [API]
- Given nested fields, when I view the dataset, then fields display as a collapsible tree with array markers. [UI]
- Given an invalid path (e.g. `a..b`, `a[`), then I get a validation error naming the problem. [API]
- Given I rename a parent, then child paths update accordingly. [API]

### US-205 See where a field is used — P0
Issue [#14](https://github.com/shripathiraman/datamappinggen/issues/14).
As a **tech lead**, I want to see every flow and mapping that uses a field or dataset so that I do not break flows when editing the catalogue.
- Given a field, when I open its "Used in" tab, then I see each flow, node pair and mapping, with links. [UI]
- Given a dataset, then "Used in" aggregates all its fields. [API]

### US-206 Browse and filter the catalogue — P1
Issue [#15](https://github.com/shripathiraman/datamappinggen/issues/15).
As a **BA**, I want to browse systems → datasets → fields and filter by name, kind and type so that I can find and reuse existing definitions.
- Given the catalogue, when I filter by text, then systems, datasets and fields matching name, path or description are shown with their full path `system › dataset › path`. [UI]
- Given 100,000 fields, then filtering returns in under 1 second. [API]

### US-207 Catalogue tree view and side inspector — P1
Issue [#155](https://github.com/shripathiraman/datamappinggen/issues/155).
As a **BA, data architect, or engineer**, I want to browse the catalogue as a collapsible `System → Dataset → Field` tree with a Side Inspector so that I can explore hierarchy and downstream usage without repeated parent paths or leaving the Catalogue screen.
- Given the Catalogue page, then **Tree** view is active by default alongside a **Tree | List** segmented toggle (`?view=list` for List), and a toolbar shows summary counts (`N systems · M datasets · K fields`), `Expand all`, and `Collapse all`. [UI]
- Given no active filters, then all Systems start collapsed; expanding a System reveals its Datasets, expanding a Dataset reveals its top-level Fields, and container/array fields (`order`, `items[]`) expand recursively via `parent_field_id` with vertical guide lines. [UI]
- Given `GET /api/catalogue/tree` with optional filters (`q`, `entity`, `system_kind`, `dataset_kind`, `data_type`), then the API returns the filtered `System → Dataset → Field` hierarchy with `matched` flags and full field metadata (`parent_field_id`, `path`, `is_array`, `data_type`, `length`, `precision`, `scale`, `nullable`, `is_key`, `description`, `example`, `missing_in_source`), while `/api/catalogue/search` stays unchanged for List view. [API]
- Given a search query or filter is active, then filters stay synced in the URL, matching branches auto-expand immediately (with dimmed non-matching ancestors and a `Clear filters` action on zero matches), and switching to **List** preserves active filters. [UI]
- Given any System, Dataset, or Field row is selected (click or `Enter`/`Space`), then a `360px` Side Inspector opens showing a clickable breadcrumb, metadata properties, on-demand `Used in` references (`/datasets/{id}/usage` or `/fields/{id}/usage`), and quick links (`Open page`, `Impact report`, `Field lineage`), dismissible via close button or `Escape`. [UI] [API]
- Given `role="tree"`, then `ArrowUp`/`ArrowDown`/`ArrowRight`/`ArrowLeft` navigate and expand/collapse nodes; all UI uses semantic tokens (WCAG 2.1 AA in Light & Dark themes), and the filter bar and Side Inspector wrap/stack cleanly on narrower viewports without horizontal overflow. [UI]

### US-208 Return to catalogue from detail, impact and lineage pages — P1
Issue [#156](https://github.com/shripathiraman/datamappinggen/issues/156).
As a **BA, data architect, or engineer**, I want a contextual `← Back to Catalogue` link and preserved tree state when opening a System, Dataset, Field, Impact report, or Field lineage from the Catalogue so that I can inspect full details without losing my place.
- Given I open a System, Dataset, Field, Impact report, or Field lineage from the Catalogue (Side Inspector or List view), then the target page displays a `← Back to Catalogue` link that returns to the Catalogue with my active search, filters, and view mode intact. [UI]
- Given I navigate to one of those pages from `Systems` or a direct URL instead, then the existing breadcrumbs stay unchanged and no `← Back to Catalogue` link is shown. [UI]
- Given I return to the Catalogue (via `← Back to Catalogue` or browser Back), then my expanded tree branches and selected Side Inspector item are restored from session state. [UI]

---

## E3 — Projects & flows (MVP1)
Epic issue [#16](https://github.com/shripathiraman/datamappinggen/issues/16).

### US-301 Manage projects — P0
Issue [#17](https://github.com/shripathiraman/datamappinggen/issues/17).
As a **BA**, I want to create projects so that flows for one initiative are grouped together.
- Given I create a project with name and description, then it opens, and it appears in the project list with its flow count. [UI]
- Given a project with flows, when I delete it, then I must confirm and its flows and mappings are deleted (catalogue entries are kept). [API]

### US-302 Create a flow from a scenario template — P0
Issue [#18](https://github.com/shripathiraman/datamappinggen/issues/18).
As a **BA**, I want to create a flow from one of the five scenario templates or blank so that I start with the right node chain.
- Given I pick template 1 (UI → API → DB), then three empty nodes of type UI, API, DB are created. [UI]
- Given templates 2, 4 and 5, then two nodes of the right types are created; template 3 creates DB → DB → DB. [API]
- Given "blank", then the flow has no nodes. [API]
- Given a template, then **New flow** offers one dataset list per step, all optional, and the flow opens with the chosen datasets linked. Only datasets that the project can use are listed (US-903), which the form says; an admin is told that choosing a dataset shares its system. [API] [UI]

### US-303 Manage nodes in a flow — P0
Issue [#19](https://github.com/shripathiraman/datamappinggen/issues/19).
As a **BA**, I want to add, reorder and remove nodes and link each to a catalogue dataset so that the flow reflects the real data path.
- Given a flow, when I add a node, then I choose its type and search-select an existing dataset or create one inline. [UI]
- Given a node with mappings, when I move or remove it, then I see a warning listing the mappings that will be deleted and must confirm. [UI][API]
- Given node positions, then they are always contiguous (1..n). [API]

### US-304 Flow diagram — P1
Issue [#20](https://github.com/shripathiraman/datamappinggen/issues/20).
As a **tech lead**, I want to see the flow as a left-to-right chain with completeness per hop so that I understand it at a glance.
- Given a flow, then nodes render left to right with type icon, system and dataset names. [UI]
- Given mappings exist, then each hop shows "mapped / total target fields". [UI]
- Given I click a hop, then the mapping grid for that node pair opens. [UI]

### US-305 Clone a flow — P2
Issue [#21](https://github.com/shripathiraman/datamappinggen/issues/21).
As a **BA**, I want to clone a flow into the same or another project so that similar integrations start from an existing spec.
- Given a flow, when I clone it, then nodes and mappings are copied and point to the same catalogue fields. [API]

---

## E4 — Field mapping & transformations (MVP1)
Epic issue [#22](https://github.com/shripathiraman/datamappinggen/issues/22).

### US-401 Map fields between adjacent nodes — P0
Issue [#23](https://github.com/shripathiraman/datamappinggen/issues/23).
As a **BA**, I want a grid listing every target field with a source picker so that I can map a node pair quickly.
- Given adjacent nodes N and N+1, when I open the hop, then all fields of N+1's dataset are listed as rows (nested as tree). [UI]
- Given a row, when I type in the source cell, then fields of N's dataset are suggested; I can pick one or several. [UI]
- Given a mapping between non-adjacent nodes, when submitted to the API, then it is rejected with 422. [API]
- Given I tab through cells and paste a column from Excel, then values fill row by row. [UI]

### US-402 Transformation type and rule — P0
Issue [#24](https://github.com/shripathiraman/datamappinggen/issues/24).
As a **BA**, I want to choose a transformation type and write the rule so that engineers know exactly how to derive the target.
- Given a mapping, then I can choose `direct`, `concat`, `lookup`, `constant` or `expression`. [UI]
- Given type `concat`, `lookup`, `constant` or `expression`, when the rule is empty, then saving fails with a message. [API]
- Given type `direct` with more than one source field, then saving fails with "use concat or expression". [API]
- Given type `constant`, then zero source fields are allowed. [API]

### US-403 Completeness and "not needed" — P0
Issue [#25](https://github.com/shripathiraman/datamappinggen/issues/25).
As a **BA**, I want to mark target fields as "not needed" and see completeness so that I know when a flow is finished.
- Given a target field, when I mark it "not needed" with a reason, then it counts as complete. [API]
- Given a hop, then completeness % = (mapped + not needed) / total target fields. [API]
- Given a flow below 100%, when I mark it `done`, then I see which hops are incomplete and must confirm. [UI]

### US-404 Type and length mismatch warnings — P1
Issue [#26](https://github.com/shripathiraman/datamappinggen/issues/26).
As an **engineer**, I want warnings when source and target types or lengths do not fit so that I catch truncation early.
- Given source `varchar(50)` and target `varchar(20)`, then the mapping shows a length warning. [UI]
- Given source `string` and target `integer` with type `direct`, then a type warning is shown. [API]
- Given warnings, then saving is never blocked. [API]

### US-405 Notes and open questions on mappings — P1
Issue [#27](https://github.com/shripathiraman/datamappinggen/issues/27).
As a **BA**, I want to add notes and flag a mapping as "open question" so that unresolved items are tracked.
- Given a mapping, when I flag it, then it shows in an "Open questions" filter for the flow. [UI]

### US-406 Suggest mappings by name — P2
Issue [#28](https://github.com/shripathiraman/datamappinggen/issues/28).
As a **BA**, I want the tool to suggest source fields whose names match target fields so that obvious mappings take one click.
- Given unmapped target `customer_id` and source `CustomerId`, then a suggestion appears (case, underscore and camelCase insensitive). [API]
- Given I accept all suggestions, then direct mappings are created only for unmapped rows. [UI]

---

## E5 — Bulk import from Excel/CSV (MVP1)
Epic issue [#29](https://github.com/shripathiraman/datamappinggen/issues/29).

### US-501 Download import templates — P0
Issue [#30](https://github.com/shripathiraman/datamappinggen/issues/30).
As a **BA**, I want to download Excel and CSV templates for fields and for mappings so that I can prepare data offline.
- Given the import page, when I download a template, then it has header row, example row and a "README" sheet explaining each column. [UI]

### US-502 Import catalogue fields — P0
Issue [#31](https://github.com/shripathiraman/datamappinggen/issues/31).
As a **BA**, I want to import fields (incl. nested paths) from Excel/CSV so that I do not type hundreds of fields.
- Given a valid file, when I upload it, then I see a preview with each row marked new, update, or error. [UI]
- Given I commit, then only valid rows are written; systems/datasets are created if "create missing" is ticked. [API]
- Given a row with system + dataset + path that already exists, then it updates the field instead of duplicating. [API]
- Given nested paths in the file, then parent fields are created as in US-204. [API]

### US-503 Import mappings — P0
Issue [#32](https://github.com/shripathiraman/datamappinggen/issues/32).
As a **BA**, I want to import mappings for a flow from Excel/CSV so that existing spreadsheet specs move into the tool.
- Given a file with source path, target path, transform type and rule per row, when I import into a hop, then mappings are created against existing fields. [API]
- Given a row referencing an unknown field, then it is an error row, unless "create missing fields" is ticked. [API]
- Given an exported flow file (US-801), when re-imported, then the result is identical (round trip). [API]

### US-504 Import error report — P1
Issue [#34](https://github.com/shripathiraman/datamappinggen/issues/34).
As a **BA**, I want to download the rejected rows with reasons so that I can fix and re-import them.
- Given an import with errors, then I can download the original rows plus an `error` column. [UI]
- Given a file over 10,000 rows, then it is processed in the background with a progress indicator. [UI]

---

## E6 — Schema auto-discovery (MVP1)
Epic issue [#35](https://github.com/shripathiraman/datamappinggen/issues/35).

### US-601 Save a database connection securely — P0
Issue [#36](https://github.com/shripathiraman/datamappinggen/issues/36).
As an **engineer**, I want to save a Postgres connection with encrypted credentials so that I can discover schemas without re-typing secrets.
- Given I save a connection, then the password is encrypted at rest with the key from `DMG_SECRET_KEY` (ADR-0003). [API]
- Given any API response or log line, then the secret never appears. [API]
- Given the key is missing at startup, then the API refuses to start with a clear error. [API]

### US-602 Discover tables and columns (Postgres) — P0
Issue [#37](https://github.com/shripathiraman/datamappinggen/issues/37).
As an **engineer**, I want to pick schemas and tables from a connection and import their columns so that the catalogue matches the real database.
- Given a connection, when I open discovery, then I see schemas and tables to select. [UI]
- Given I import selected tables, then one dataset per table and one field per column (type, length, nullable, PK) are created under the chosen system. [API]
- Given discovery runs, then only metadata catalogs are queried, never table rows. [API]

### US-603 Support SQL Server, Oracle and MySQL — P1
Issue [#38](https://github.com/shripathiraman/datamappinggen/issues/38).
As an **engineer**, I want the same discovery for SQL Server, Oracle and MySQL so that all our common databases are covered.
- Given a connection for each engine, then test connection and discovery behave as in US-602. [API] (integration tests against containers)
- Given a driver is unavailable, then that engine is hidden with a message, not a crash. [API]

### US-604 Re-discover and show drift — P1
Issue [#39](https://github.com/shripathiraman/datamappinggen/issues/39).
As an **engineer**, I want to re-run discovery and see added, removed and changed columns so that the catalogue stays current.
- Given a previously discovered table, when I re-run, then I see added, removed and type-changed columns before applying. [UI]
- Given a removed column is mapped, then it is flagged `missing in source`, not deleted, and its mappings are highlighted. [API]

### US-605 Test connection and read-only advice — P1
Issue [#40](https://github.com/shripathiraman/datamappinggen/issues/40).
As an **engineer**, I want to test a connection and be warned if the account can write so that discovery is safe.
- Given I click "Test", then I see success or a specific error (auth, network, database not found). [UI]
- Given the account has write privileges (where detectable), then I see a warning recommending a read-only account. [API]

### US-606 Import API fields from sample JSON, OpenAPI or JSON Schema — P0
Issue [#55](https://github.com/shripathiraman/datamappinggen/issues/55).
As an **engineer or BA**, I want to create an API dataset's fields by pasting a sample JSON payload or uploading an OpenAPI 3 / JSON Schema file so that I don't type nested API fields by hand.
- Given I paste a sample JSON payload into an API dataset, then one field per key is created with nested paths (e.g. `order.items[].sku`), parent links and inferred types. [API]
- Given I upload an OpenAPI 3.x file (JSON or YAML), then I can pick an operation and request or response body, and its schema becomes fields, including `$ref` resolution, required → not nullable, and descriptions. [API]
- Given I upload a JSON Schema file, then fields are created the same way. [API]
- Given the dataset already has fields, then I see a preview of new, changed and unchanged fields before applying; existing fields are matched by path, never duplicated. [UI]
- Given an invalid file or JSON, then I see a clear error and nothing is saved. [API]
- Given a circular `$ref`, then expansion stops at the repeated schema and it is flagged, without hanging. [API]

---

## E7 — Search, lineage & impact (MVP1)
Epic issue [#41](https://github.com/shripathiraman/datamappinggen/issues/41).

### US-701 Global search — P0
Issue [#42](https://github.com/shripathiraman/datamappinggen/issues/42).
As a **tech lead**, I want one search box across systems, datasets, fields and flows so that I find anything in seconds.
- Given a query, then results are grouped by type, show `system › dataset › path`, and link to the record. [UI]
- Given matches on name, path or description (partial and case-insensitive), then they are returned in under 1 second at MVP1 scale. [API]

### US-702 Field lineage — P0
Issue [#43](https://github.com/shripathiraman/datamappinggen/issues/43).
As a **tech lead**, I want to see where a field comes from and where it goes across all flows so that I understand its full journey.
- Given a field, when I open lineage, then upstream and downstream fields are shown hop by hop across flows that share catalogue fields. [UI]
- Given a cycle, then traversal stops at visited fields and marks the cycle. [API]
- Given 10 hops, then the lineage API responds in under 2 seconds. [API]

### US-703 Impact report — P0
Issue [#44](https://github.com/shripathiraman/datamappinggen/issues/44) (UX navigation & filter polish in [#196](https://github.com/shripathiraman/datamappinggen/issues/196)).
As a **tech lead**, I want an impact report for a field or dataset so that I can assess a change before making it.
- Given a field or dataset, then the report lists affected projects, flows, hops, mappings and transform rules, along with any mapping `note` and `open_question` caveats, directional side badges (`Reads from` / `Writes to`), and URL-synced quick report filters (`Side` with `Reads from` / `Writes to`, `Project / Flow`, `Transform`, `Open questions only`). [UI]
- Given an impact report row, then Project, Flow, Hop, and Field (opening its dataset with the field selected) are navigable alongside `Open mapping`, and destination pages display `← Back to impact results` to return to the same filtered report. [UI]
- Given the report, when I export it, then I get an .xlsx file with the same rows. [API]
- Given a mapping that writes a field which other mappings read, then those are listed too, step by step to the end of the path (as in field lineage, plus reusable lookups), each marked with its step (**Step 1** uses the field itself); a loop ends at a field already followed. Above 2,000 rows the further steps are cut and the report says so. [API] [UI]
- Given any report, then it says that it covers only projects the reader can access. [API] [UI]

### US-704 Impact report menu and hub page — P1
Issue [#115](https://github.com/shripathiraman/datamappinggen/issues/115) (updated in [#196](https://github.com/shripathiraman/datamappinggen/issues/196)).
As a **tech lead**, I want a dedicated Impact menu item in the main navigation and a hub page where I can search for any dataset or field so that I can run an impact report in one click without drilling through Systems.
- Given any signed-in user, then an **Impact** link is visible in the main navigation rail and opens `/impact`. [UI]
- Given `/impact`, when I filter and select a dataset, field, or flow using **Find an impact target**, then the picker collapses into a compact summary bar with an actionable detail link and **Change target** button, the wide-page report is displayed inline (without a redundant `Open full report` button), and an **Export .xlsx** action is available. [UI]

### US-705 Aggregate impact and lineage for parent object fields — P1
Issue [#135](https://github.com/shripathiraman/datamappinggen/issues/135).
As a **tech lead**, I want impact reports, usage and lineage on a parent `object` or array field (such as `order` or `order.items[]`) to aggregate all descendant leaf fields so that changing a nested structure does not falsely report zero impact.
- Given a parent `object` or array field with mapped descendant leaf fields, when I open its Impact report (US-703, US-704), then all mappings referencing any descendant field are listed and exported to `.xlsx`. [API] [UI]
- Given a parent `object` or array field with mapped descendant leaf fields, when I open its Field lineage (US-702) or Used in (US-205), then upstream/downstream hops for its descendant fields are included. [API]

### US-706 Flow-level impact report — P2
Issue [#136](https://github.com/shripathiraman/datamappinggen/issues/136).
As a **tech lead**, I want an impact report for a data flow showing which other projects and flows share or depend on the datasets touched by its nodes so that I can assess cross-flow impact before changing a flow.
- Given a flow, when I open its Impact report from the flow page or `/impact`, then it lists affected external projects, flows, hops and mappings across the datasets linked to the flow's nodes, explains that the flow's own internal mappings are excluded, shows `Projects › <Project> › <Flow>` breadcrumbs on the full-report page, and provides an **Export .xlsx** action. [API] [UI]

---

## E8 — Excel export (MVP1)
Epic issue [#45](https://github.com/shripathiraman/datamappinggen/issues/45).

### US-801 Export a flow — P0
Issue [#46](https://github.com/shripathiraman/datamappinggen/issues/46).
As a **BA**, I want to export a flow's mappings to Excel so that I can share it for sign-off.
- Given a flow, when I export, then I get one sheet per hop with source path, target path, types, transform type, rule and notes, plus a summary sheet. [API]
- Given the exported file, then it can be re-imported (US-503). [API]

### US-802 Export a dataset — P1
Issue [#47](https://github.com/shripathiraman/datamappinggen/issues/47).
As an **engineer**, I want to export a dataset's fields to Excel so that I can share the definition.
- Given a dataset, then the export uses the same columns as the field import template. [API]

### US-803 Export a whole project — P1
Issue [#48](https://github.com/shripathiraman/datamappinggen/issues/48).
As a **BA**, I want to export all flows of a project in one workbook so that stakeholders get a single document.
- Given a project, then the workbook has a summary sheet and one sheet per flow hop. [API]

---

## E9 — Shared deployment & SSO (MVP2)
Epic issue [#49](https://github.com/shripathiraman/datamappinggen/issues/49).

### US-901 Deploy on a shared server — P0
As an **admin**, I want to deploy the same images on a shared server with TLS and backups so that the team works on one instance.
- Given a server with Docker, when I follow the deployment guide, then the app runs behind HTTPS with a nightly `pg_dump` backup. [Ops]

### US-902 Single sign-on (OIDC) — P0
As a **user**, I want to sign in with company SSO so that I do not manage another password.
- Given OIDC settings, when I sign in, then I am redirected to the IdP and back, and a user is created on first login. [UI]
- Given SSO is on, then local login is disabled except for a break-glass admin. [API]

### US-905 My account: change my own password — P1
Issue [#313](https://github.com/shripathiraman/datamappinggen/issues/313), milestone MVP3.
As a **user**, I want to change my own password so that nobody else, including the admin who created my account, knows it.
- Given I am signed in, when I open "My account" from the user menu, then I see my name, username and role. [UI]
- Given my current password and a new one of at least 12 characters, when I save, then the new one works, the old one doesn't, and my other sessions end while this one stays. [API][UI]
- Given my current password is wrong, or the new one is too short or unchanged, then nothing changes and I see why. [API][UI]
- Given an admin created my account or reset my password, when I next sign in, then I must choose a new password before anything else; until then the API answers 403 to everything except who I am, changing the password and signing out. [API][UI]
- Given an account from before this change, or the first admin from `.env`, then no change is forced. [API]

### US-903 Project members and project access — P1
Issue [#314](https://github.com/shripathiraman/datamappinggen/issues/314), milestone MVP3.
As a **project owner**, I want to choose who can see and edit my project so that people only reach the projects they work on.
- Given I create a project, then I am its Owner; an Owner or an admin adds, changes and removes members, and the last Owner stays unless an admin removes them. [API][UI]
- Given I manage the members, then **Add member** in the page's header and **Edit** beside a member open the right detail drawer. It holds their role and Remove; an admin also gets a link to the account on the Users page, the only place to deactivate it. [UI]
- Given an account whose role is Viewer, then it can only be a Viewer of a project. An account that becomes a Viewer becomes one in all its projects, and the admin is told so first. (BUG-232) [API][UI]
- Given I am not a member of a project, then anything in it answers 404, and its names and counts appear nowhere. [API][UI]
- Given I am a Viewer in a project, when I try to change anything in it, then I get 403 and the edit controls are hidden. [API][UI]
- Given a user is marked "All projects", then they reach every current and future project. [API][UI]
- Given I add a system, then I choose which of my projects it belongs to, and only people with access to that project see it. An admin shares it with more projects, or stops, unless a flow or a lookup there uses it. [API][UI]
- Given data from before this change, then a project belongs to its creator, a system to every project that uses it, and what is left over is for admins only. [API]

### US-906 Show each user's projects on the Users page — P2
Issue [#315](https://github.com/shripathiraman/datamappinggen/issues/315), milestone MVP3.
As an **admin**, I want to see which projects each user can reach so that I can check and correct access in one place.
- Given I am an admin, when I open the Users page, then each user shows how many projects they belong to, or "All projects". [API][UI]
- Given I open a user, then I see their projects, linked, with their role in each, and can add them to a project, change their role or remove them. [API][UI]
- Given I open the Projects tab, pick other roles and choose a new project, then one Save saves it all, and a refused one is named and stays picked. Removing someone, changing access to all projects and deactivating ask me to confirm first. (BUG-233) [UI]
- Given I am not an admin, then the API answers 403. [API]

### US-904 Import laptop data into the shared server — P1
As a **BA**, I want to import what I captured on my laptop into the shared server so that MVP1 work is not lost.
- Given a full project export from MVP1, when imported on the server, then catalogue entries are matched by system + dataset + path and not duplicated. [API]

---

## E10 — Change control: versioning & approvals (MVP2)
Epic issue [#50](https://github.com/shripathiraman/datamappinggen/issues/50).

### US-1001 Mapping history — P1
As a **tech lead**, I want to see the change history of a flow's mappings so that I know what changed and when.
- Given a mapping is changed, then the previous value, who and when are recorded and viewable. [API]

### US-1002 Review and sign-off — P2
As a **BA**, I want to submit a flow for review and record approval so that sign-off happens in the tool instead of email.
- Given a flow in review, when an approver approves, then the flow is locked as `approved` until reopened. [API]

---

## E11 — AI assist (Later, not broken down)
Epic issue [#51](https://github.com/shripathiraman/datamappinggen/issues/51).
MCP server for catalogue and lineage, semantic search over fields with pgvector, AI mapping suggestions, possibly MCP-UI widgets. Stories will be written once MVP1 data exists.

---

## E12 — Tech improvement (MVP1)
Epic issue [#62](https://github.com/shripathiraman/datamappinggen/issues/62). Usability improvements to the app shell that don't belong to a functional epic.

### US-1201 Collapse and expand the sidebar — P2
Issue [#64](https://github.com/shripathiraman/datamappinggen/issues/64).
As a **BA or engineer** working on wide mapping tables, I want to collapse the sidebar into an icon-only rail so that the mapping grid gets more width.
- Given I am signed in on a screen 900px or wider, when I press the collapse button, then the sidebar shrinks to an icon-only rail, the main area widens, and every nav link is still reachable. [UI]
- Given the sidebar is collapsed, when I hover or keyboard-focus a nav icon, then its label shows as a tooltip and the link keeps its accessible name. [UI]
- Given the toggle, then it is a button with `aria-expanded` and `aria-controls`, labelled "Collapse sidebar" / "Expand sidebar", operable with Enter/Space, with a visible focus ring. [UI]
- Given I collapsed the sidebar, when I reload or sign in again on the same browser, then it is still collapsed (stored in localStorage, per browser). [UI]
- Given the sidebar is collapsed, then the user block shows only the sign-out icon and sign-out still works. [UI]
- Given a screen narrower than 900px, then the toggle is hidden and the existing top-bar layout is unchanged. [UI]
- Given the user prefers reduced motion, then the width change is not animated. [UI]

### US-1202 Choose light, dark or system theme — P2
Issue [#66](https://github.com/shripathiraman/datamappinggen/issues/66). Build after US-1201, because both change the bottom of the sidebar.
As a **BA or engineer** spending long sessions in the tool, I want to pick a light, dark or system theme so that the app is comfortable in my lighting and matches my OS.
- Given the user menu at the bottom of the sidebar (opened from my name), then it has a "Theme" radio group (Light, Dark, System) and Sign out, and System is selected by default. [UI]
- Given I pick Light or Dark, then every page, dialog, table, badge and the focus ring switch at once without a reload. [UI]
- Given System is selected, when the OS switches between light and dark, then the app follows without a reload. [UI]
- Given I chose a theme, when I reload or open the login page, then it is applied before first paint (no flash of the wrong theme), stored in localStorage per browser. [UI]
- Given either theme, then every text pair meets 4.5:1 and non-text UI meets 3:1, checked by an axe run in Playwright for each theme. [UI]
- Given either theme, then native controls (inputs, scrollbars) follow it through `color-scheme`. [UI]
- Given the sidebar is collapsed (US-1201) or the screen is narrower than 900px, then the user menu, and with it the theme control, is still reachable by mouse and keyboard. [UI]

### US-1203 Right-side detail drawer with unsaved-changes guard and record pagination — P2
As a **BA, data engineer, or admin** working in dense tables and flow canvases, I want entity creation, editing, and inspection forms to open in a right-side detail drawer with row highlighting, unsaved-changes protection, and prev/next record stepping so that I keep surrounding context and can review or update records in sequence without losing work.
- Given Systems, System Detail (Datasets), Connections, Discover tables, Dataset Detail (Fields), Projects, Project Detail (New flow), Flow Workspace (Nodes, Settings, Clone), and Users, when I trigger create, edit, or inspect, then a right-docked `<dialog>` drawer slides in (`520px` standard; `640px` wide for Field details and Discover tables; `100vw` below `640px`) with a sticky header, independently scrollable body, and background scroll lock; wide import previews (`Import API schema`, `Import mappings` at `960px`) and the `Test connection` password prompt (`520px`) remain centered modals, and `CatalogueSideInspector` (US-207) is unchanged. [UI]
- Given any table row on Systems, Datasets, Connections, Fields (including parent object rows, excluding expand/collapse chevrons), Projects, or Users, when I click a non-interactive area of the row or its Edit/View/Manage button, then that record opens in the drawer and the active row is highlighted (`--accent-wash`). [UI]
- Given an open drawer with no unsaved `<form>` changes (including non-edit search/filter inputs), when I click the dimmed backdrop, press `Escape`, or click `×`, then the drawer closes immediately; when `<form>` inputs differ from their initial open snapshot, all three triggers and prev/next pagination intercept dismissal and show an inline `role="alert"` banner under the sticky header with `Keep editing` (auto-focused) and `Discard changes` (`Discard & continue` on pagination). [UI]
- Given an existing-record detail drawer opened from Systems, Datasets, Fields (visible/expanded rows), Connections, Projects, or Users, then the sticky header shows `‹` / `›` buttons and a `tabular-nums` counter (e.g. `1 / 12`) beside `×` to step through visible records and scroll the active row into view (omitted on "Add new" forms and centered modals). [UI]
- Given Light and Dark themes and `prefers-reduced-motion: reduce`, then the drawer uses semantic tokens only, meets WCAG 2.1 AA contrast and 44px close-button targets, and disables slide/fade animations when reduced motion is preferred. [UI]

## E13 — Tech debt (MVP1)
Epic issue [#99](https://github.com/shripathiraman/datamappinggen/issues/99). Shortcuts and hardening left from earlier epics, found in the 2026-12-15 status review. MVP2 tech-debt stories (`US-1501`, `US-1502`, `US-1503`, formerly `US-1302`, `US-1304`, `US-1305`) were moved to [E15 — Tech debt (MVP2)](#e15--tech-debt-mvp2).

### US-1301 Build the app without a .env file — P1
Issue [#100](https://github.com/shripathiraman/datamappinggen/issues/100). MVP1. Today `docker-compose.yml` uses `${ADMIN_PASSWORD:?...}`, which Compose checks for every command, so even `build` and `config` fail without `.env`. The API already refuses to create the first admin without a valid `ADMIN_PASSWORD` (`backend/src/auth/service.py`).
As an **admin installing the app**, I want `docker compose build` to work before I have created `.env` so that a missing password is reported once, at first start, with a clear message.
- Given no `.env` file, when I run `docker compose build`, then it succeeds. [CI]
- Given no users exist and `ADMIN_PASSWORD` is unset or shorter than 12 characters, when the stack starts, then the API stops with one message that names `ADMIN_PASSWORD`, the 12-character minimum and `cp .env.example .env`. [API]
- Given at least one user exists, when the stack starts without `ADMIN_PASSWORD`, then it starts normally. [API]
- Given the README install steps, then they still say to set `ADMIN_PASSWORD` before the first `up`. [CI]

### US-1303 Cap the dataset list when a system delete is blocked — P2
Issue [#102](https://github.com/shripathiraman/datamappinggen/issues/102). MVP1. Every other delete guard caps its list at `BLOCKER_LIMIT` (50). `_raise_if_system_has_datasets` in `backend/src/catalogue/service.py` returns every dataset.
As an **editor** deleting a system that still has many datasets, I want the blocking message to stay short so that the API answer and the dialog stay usable.
- Given a system with more than 50 datasets, when I delete it, then the API answers 409 with at most 50 datasets plus the total count. [API]
- Given that answer, then the delete dialog lists those datasets and says how many more there are. [UI]
- Given a system with 50 or fewer datasets, then the answer and dialog are unchanged. [API]

---

## E15 — Tech debt (MVP2)
Epic issue [#151](https://github.com/shripathiraman/datamappinggen/issues/151). Tech debt and hardening stories targeted for **MVP2** (moved from E13 [#99](https://github.com/shripathiraman/datamappinggen/issues/99)).

### US-1501 Move the web image back to nginx stable — P2
Issue [#101](https://github.com/shripathiraman/datamappinggen/issues/101). MVP2 (moved from MVP1: upstream `1.30.7-alpine` not yet published). The web image uses `nginxinc/nginx-unprivileged:1.31-alpine` (mainline) because stable 1.30.6 had critical CVEs when E1 shipped. Build this only when a stable tag passes the scan.
As an **admin**, I want the web image on the nginx stable line so that it gets fewer breaking changes while staying free of known critical vulnerabilities.
- Given a stable `nginx-unprivileged` alpine tag with no critical or high findings in Trivy, then `frontend/Dockerfile` uses it. [CI]
- Given the change, then the required "Trivy image scan" check and the E2E job stay green. [CI]
- Given no stable tag passes Trivy, then the image stays on mainline and this issue says which tag was checked and when.

### US-1502 Limit repeated failed sign-ins — P1
Issue [#103](https://github.com/shripathiraman/datamappinggen/issues/103). MVP2. `POST /api/auth/login` has no limit today. Acceptable on one laptop (MVP1), needed before the MVP2 shared server. Local login stays for the admin account even after SSO.
As an **admin** running the app on a shared server, I want repeated failed sign-ins slowed down so that passwords can't be guessed by brute force.
- Given 5 failed sign-ins for the same username from the same client within 15 minutes, when another attempt is made, then the API answers 429 with `Retry-After`, even if the password is right. [API]
- Given many failed sign-ins from one client across different usernames, then that client is limited too (default 50 per 15 minutes). [API]
- Given a successful sign-in, then that username's failure count for that client resets. [API]
- Given a limit from another client, then a user signing in from their own client is not locked out (no account-wide lockout). [API]
- Given the API is behind the bundled nginx, then the client address comes from the proxy header that nginx sets, not from one the caller sends. [API]
- Given a 429, then the login page shows when to try again. [UI]
- Given the limits, then they can be changed through environment variables documented in `.env.example`. [API]

### US-1503 Keep an audit log of deletes — P1
Issue [#104](https://github.com/shripathiraman/datamappinggen/issues/104). MVP2. Records only carry created/updated stamps (US-104), so a deleted record leaves no trace. **Open decision:** keep this as its own log, or fold it into E10 US-1001 Mapping history as one audit log.
As an **admin** on a shared server, I want every delete recorded so that I can find out who removed a system, dataset, field, project, flow, node, mapping or user, and what went with it.
- Given any delete of a system, dataset, field, project, flow, node, mapping or user, then an audit entry is written in the same transaction with who, when, the entity type, its id and name or path, and the number of records removed with it. [API]
- Given the delete fails or is blocked (409), then no entry is written. [API]
- Given I am an admin, then I can list entries filtered by entity type, user and date range, newest first. [API] [UI]
- Given I am an editor or viewer, then the audit log API answers 403 and the page is not in the menu. [API] [UI]
- Given an entry, then no API can change or delete it. [API]

### US-1504 Back up and restore the laptop database — P0
Issue [#233](https://github.com/shripathiraman/datamappinggen/issues/233). MVP2 (needed now: real project data goes in after the 2026-12-19 scope check). The PRD promised a documented `pg_dump` command, but the README had none; data lives only in the `dmg-data` Docker volume.
As the **person running the app on a laptop**, I want a documented backup and restore so that real mapping data is not lost if the Docker volume is removed.
- Given the README, then it has Backup and Restore steps that work in PowerShell and bash and keep the dump byte-exact. [Docs]
- Given a backup, then the README says to keep `.env` (`DMG_SECRET_KEY`) with it, because saved connection passwords can't be read without that key. [Docs]
- Given the restore steps, then they have been tested once on a copy of the database. [Ops]

---

## E14 — Sample data (MVP1)
Epic issue [#128](https://github.com/shripathiraman/datamappinggen/issues/128).

### US-106 Load sample data — P2
Issue [#8](https://github.com/shripathiraman/datamappinggen/issues/8).
As a **new user**, I want to load sample data covering all five scenarios so that I can learn the tool before entering real projects.
- Given an empty instance, when an admin clicks "Load sample data", then the five [sample projects](sample-projects.md), one per scenario, are created. [UI]
- Given sample data exists, when the admin clicks "Remove sample data", then only the sample records are removed. [API]

_Moved from E1 on 2026-12-14 to E4, then to E14 on 2026-12-16. It keeps its US-106 id and issue #8._

### US-1401 Sample field metadata, sizes and mismatch warnings — P1
Issue [#129](https://github.com/shripathiraman/datamappinggen/issues/129).
As a **new user**, I want sample fields to include realistic sizes, precision/scale, nullability, keys, descriptions, examples and mismatch cases so that I can see type and length warnings in action.
- Given sample data is loaded, then P4 `ITEM_DESC` (length 255) → `name` (length 120) triggers a length mismatch warning, and at least one `direct` mapping triggers a type mismatch warning (US-404). [API] [UI]
- Given sample fields, then `is_key`, `nullable`, `description` and `example` metadata are populated on representative fields (US-203). [API]

### US-1402 Sample mapping notes and open questions — P1
Issue [#130](https://github.com/shripathiraman/datamappinggen/issues/130).
As a **new user**, I want sample mappings to include notes and open questions so that I can explore the Open questions workflow without creating my own data first.
- Given sample data is loaded, then at least two sample mappings carry a `note` and at least one is flagged `open_question = true` and appears in the flow's Open questions filter (US-405). [API] [UI]

### US-1403 Draft sample flow with partial completeness and name-match suggestions — P1
Issue [#131](https://github.com/shripathiraman/datamappinggen/issues/131).
As a **new user**, I want a draft sample flow with unmapped target fields so that I can see partial hop completeness and test Suggest mappings by name.
- Given sample data is loaded, then at least one sample flow is `draft` with at least one hop below 100% completeness and unmapped target fields whose names match source fields for US-406 suggestions. [API] [UI]

### US-1404 Cross-flow and multi-project sample dataset reuse — P1
Issue [#132](https://github.com/shripathiraman/datamappinggen/issues/132).
As a **new user**, I want a sample dataset and its fields reused across multiple projects and flows so that Impact Report, Used in and cross-flow Field Lineage show meaningful multi-flow results.
- Given sample data is loaded, then at least one sample dataset and its fields appear in at least two projects/flows, so Impact Report (US-703, US-704) reports `>= 2` projects and `>= 2` flows and Field Lineage (US-702) traverses across flows. [API] [UI]

### US-1405 Sample file and view dataset kinds — P2
Issue [#133](https://github.com/shripathiraman/datamappinggen/issues/133).
As a **new user**, I want sample data to include `file` systems/datasets/nodes and `view` datasets so that every catalogue and flow node kind is represented.
- Given sample data is loaded, then the sample catalogue includes at least one `file` system/dataset (with a `File` flow node) and one `view` dataset. [API]

### US-1406 Sample project for DataMappingGen UI → API → DB — P2
Issue [#141](https://github.com/shripathiraman/datamappinggen/issues/141).
As a **new user or team member**, I want a sample project (or seedable flow) capturing DataMappingGen's own `UI → API → DB` data mappings—built using the app's DB connection discovery and API schema (OpenAPI) import—so that the tool documents its own architecture as a realistic end-to-end reference.
- Given the DataMappingGen Postgres DB connection (US-602) and OpenAPI schema (`/api/openapi.json`, US-606), then the core catalogue datasets (`ui_screen`, `api_endpoint`, `table`) and fields for DataMappingGen's main flows can be captured and mapped end to end (`UI → API → DB`). [API] [UI]
- Given sample data is loaded (or the DataMappingGen sample is seeded), then it is tagged as sample data (`is_sample`) so "Remove sample data" cleans it up cleanly without touching user-created projects. [API]

### US-1407 Clean up all sample catalogue and project data on remove — P1
Issue [#148](https://github.com/shripathiraman/datamappinggen/issues/148).
As an **admin**, I want "Remove sample data" to remove every sample project, flow, mapping, field, dataset, and system (while preserving any sample rows now referenced by user-created flows and reporting them), so that no orphaned sample data remains in the catalogue.
- Given sample data is loaded (BlueHarbor Retail and/or DataMappingGen), when an admin clicks "Remove sample data", then all unreferenced `is_sample` projects, flows, mappings, fields (including nested parent/child fields), datasets, and systems are deleted, while user-created records remain untouched. [API] [UI]
- Given orphaned `is_sample` systems, datasets, or fields remain after sample projects are removed, then `GET /api/projects/sample-data` still reports sample data present so "Remove sample data" stays enabled in the UI until all unreferenced sample data is cleaned up. [API] [UI]

---

## E16 — Complex data mapping & branching flows (MVP2 → Later)
Epic issue [#166](https://github.com/shripathiraman/datamappinggen/issues/166).

> **Deferred to Later (2026-12-19).** The remaining stories of this epic are in the `Later` milestone; see the PRD re-plan section.

### US-1601 Multi-source (N:1) and multi-target (1:N) flow topologies — P0
Issue [#168](https://github.com/shripathiraman/datamappinggen/issues/168).
As a **BA or architect**, I want to connect multiple source nodes into one target node and fan out one source node to multiple targets so that real-world integrations and warehouse loads are modeled accurately.
- Given a flow, when I connect two source nodes (`CRM.Customers` and `Billing.Accounts`) into one target node (`DWH.Dim_Customer`), then both directed edges are saved and rendered in the flow diagram without data loss. [API][UI]
- Given one source node connected to two target nodes (`1:N`), when I click either branch in the flow diagram, then the mapping grid opens for that specific target branch. [UI]
- Given an edge that would create a cycle (`A -> B -> A`), when submitted to the API, then it is rejected with `422` and a clear cycle message. [API]
- Given an existing MVP1 linear flow with no explicit edges, when opened in MVP2, then it renders and functions identically to MVP1. [API][UI]
- Given a linear flow (with or without mappings), when the first connection is added, then its existing chain hops are kept as explicit edges, so no hop or mapping is silently dropped; a connection that would reverse the chain is rejected as a cycle (`422`). [API] *(added 2026-12-18 after review)*
- Given a branching flow, then the flow diagram draws each connection as a wire between node cards, each wire carries its hop's completeness chip that opens that hop's grid, and a writer can connect two nodes by dragging from a node's handle onto another node (invalid drops such as loops are greyed out while dragging). [UI] *(added 2026-12-18)*
- Given any flow, when a writer opens **Connections** (from "Connect nodes" or a node's connections button), then a "Sends data to" checklist adds or removes that node's connections; choices that would loop are disabled with the reason, and removing a hop with mappings asks for confirmation first. [UI] *(added 2026-12-18)*
- Given a branching flow with nodes that no connection touches, then those nodes are shown in a "Not connected" tray and a warning names them, since they cannot be mapped and do not count toward completeness. [UI] *(added 2026-12-18)*

### US-1602 Dedicated hop transform steps (Join, Filter, Aggregate, Split) — P0
Issue [#169](https://github.com/shripathiraman/datamappinggen/issues/169).
As a **BA or engineer**, I want to define dataset-level `join`, `filter`, `aggregate`, and `split` steps on a hop in a dedicated Transform Step drawer so that complex shaping rules are structured and not duplicated across field rows.
- Given a hop with multiple incoming source nodes, when I open the Transform Step drawer and add a `join` step with join type (`inner`, `left`, `right`, `full`), source datasets, and join key pairs, then the step is saved and a compact `Join` badge displays on the hop. [API][UI]
- Given a hop, when I add a `filter` step with a predicate condition and plain-English summary, then it is saved and displayed in the hop badge list. [API][UI]
- Given a hop, when I add an `aggregate` step with group-by fields and aggregate measures (`SUM`, `COUNT`, `MIN`, `MAX`, `AVG`) with output aliases, then those aliases become selectable as sources in the hop's mapping grid. [API][UI]
- Given a `1:N` branching source node, when I add a `split` step defining routing conditions per target node, then each outgoing branch displays its routing label in the flow diagram. [API][UI]
- Given a transform step with missing required `step_spec` fields or empty summary, when submitted to the API, then saving fails with `422`. [API]

### US-1603 Field-level Calculate and Rule & Lineage Inspector drawer — P0
Issue [#170](https://github.com/shripathiraman/datamappinggen/issues/170).
As a **BA**, I want to author multi-source `calculate` mappings and inspect field lineage in a right slide-over inspector drawer so that the main mapping grid remains fast and uncluttered.
- Given a hop with multiple source nodes, when I map a target field with type `calculate`, then I can select multiple source fields across any incoming source node of that hop and enter a calculation expression in the Rule & Lineage Inspector drawer. [UI][API]
- Given a `calculate` mapping is saved, then the grid cell displays a compact summary chip (e.g., `Calculate (2 sources)`) without expanding row height excessively. [UI]
- Given any row in the mapping grid, when I open the Rule & Lineage Inspector, then I see the field's upstream/downstream lineage and transform details without navigating away from the flow page. [UI]

### US-1604 Step-level dependency tracking in Lineage & Impact reports — P1
Issue [#171](https://github.com/shripathiraman/datamappinggen/issues/171).
As a **tech lead**, I want fields used in `join` keys, `filter` predicates, `aggregate` group-bys, and `split` conditions to appear in Lineage and Impact reports so that schema changes never break hidden step dependencies.
- Given `CRM.Customers.customer_id` is used only as a `join` key (and not mapped directly to a target column), when I run the Impact Report for `CRM.Customers.customer_id`, then the `join` step and affected flow appear in the report and `.xlsx` export. [API][UI]

---

## E17 — Reusable transformation & lookup library (MVP2 → Later)
Epic issue [#167](https://github.com/shripathiraman/datamappinggen/issues/167).

> **Deferred to Later (2026-12-19).** The remaining stories of this epic are in the `Later` milestone; see the PRD re-plan section.

### US-1701 Project-scoped reusable transformation rules — P0
Issue [#173](https://github.com/shripathiraman/datamappinggen/issues/173).
As a **BA**, I want to save and reuse standardized transformation rules within my project so that teammates apply consistent business logic without copy-pasting formulas.
- Given I am in a project, when I open its Rules Library, then I can create, edit and list named rules of type `concat`, `constant` or `expression` that belong to that project. [API][UI]
- Given a mapping row is open in the side edit panel, when I click "Save as reusable rule" and give it a name, then the row's rule is saved to the project's library and the row uses it. [API][UI]
- Given a mapping row is open in the side edit panel, when I pick a saved rule, then the row is linked to that rule. [API][UI]
- Given a rule exists in Project A, when a BA in Project B opens the Rules Library or the rule picker, then Project A's rule is not shown. [API][UI]
- Given a row uses a reusable rule, then the rule's name and text are shown in the mapping grid and the Excel export. [API][UI]
- Given a rule is used by one or more mappings, when I edit it, then the affected mappings are listed and the change is saved only after I confirm. Every linked mapping then shows the new text. [API][UI]
- Given a rule is used by one or more mappings, when I try to delete it, then the delete is blocked (`409`) and the mappings that use it are listed. A rule that no mapping uses can be deleted. [API][UI]
- Given a row uses a reusable rule, then its rule text is read-only on the row. When I click "Detach", the text is copied to the row as normal editable text and the link to the rule is removed. [API][UI]

### US-1702 Reusable structured lookup definitions — P0
Issue [#174](https://github.com/shripathiraman/datamappinggen/issues/174).
As a **BA**, I want to define a reusable lookup once against a Catalogue dataset (reference table, match key, return field, default value) so that every flow in the project reuses the exact same lookup definition.
- Given a reference dataset exists in the Catalogue (e.g., `Ref.Countries`), when I create a `lookup` rule selecting `reference_dataset_id`, `match_key_field_id`, `return_field_id`, and `default_value`, then it is saved in the project's Rules Library. [API][UI]
- Given a mapping uses a reusable lookup rule, when a tech lead runs an Impact Report on `Ref.Countries` or its match/return fields, then all flows using that lookup are listed. [API]

### US-1703 Rule versioning and non-blocking upgrade notifications — P1
Issue [#176](https://github.com/shripathiraman/datamappinggen/issues/176).
As a **BA or tech lead**, I want edits to published reusable rules to create a new version (`v2`, `v3`) while keeping existing flows pinned to their current version so that approved mappings are never silently altered.
- Given `Standardize Phone (v1)` is published and used by 2 flows, when I edit its formula and publish `v2`, then `v1` remains immutable and both existing flows stay pinned to `v1`. [API]
- Given a flow has a mapping pinned to `v1` when `v2` is published, when I open that flow's mapping grid, then a non-blocking `"v2 available"` badge appears on the row and lets me preview the diff and upgrade in one click. [UI][API]

### US-1704 Promote project rule to Global and dependency delete guards — P1
Issue [#177](https://github.com/shripathiraman/datamappinggen/issues/177).
As an **admin**, I want to promote proven project rules to Global scope and prevent deletion of rules currently in use so that enterprise standards stay safe and governable.
- Given a project-scoped rule, when an admin clicks "Promote to Global" (and no global name collision exists), then `scope` becomes `'global'` and the rule becomes selectable across all projects. [API][UI]
- Given a non-admin (`editor` or `viewer`) calls the promote endpoint, then the API returns `403`. [API]
- Given a rule version is referenced by one or more mappings, when a user attempts to delete it, then deletion is blocked (`409`) and the referencing flows and mappings are listed. [API][UI]

## E18 — Flexible Excel/CSV import & reusable import profiles (MVP2)


> **Deferred to Later (2026-12-19).** The remaining stories of this epic are in the `Later` milestone; see the PRD re-plan section.
### US-1801 Column-mapped import for non-standard Excel/CSV files (Fields & Mappings) — P0
Issue [#180](https://github.com/shripathiraman/datamappinggen/issues/180).
As a **BA**, I want to upload spreadsheets with arbitrary column names and header rows and map incoming headers to DataMappingGen fields so that I do not have to manually reformat vendor or legacy files into a fixed template.
- Given I upload a `.xlsx`, `.xls`, or `.csv` file for Catalogue Fields or Flow Mappings where headers are on row 4 and named differently from the standard template, when I select the worksheet and header row `4`, then the Column Mapper auto-matches recognized columns (exact, normalized, and synonym matches) and displays 3 sample data rows per column. [API][UI]
- Given unmapped incoming columns remain, when I map them to DataMappingGen target fields or mark them `Ignore` and click `Preview`, then the normalized rows run through standard validation preview without requiring a fixed template. [API][UI]
- Given required target attributes (such as `path` for fields or `target_path` for mappings) are not yet mapped, then `Preview` remains disabled with a clear inline prompt naming the missing required mappings. [UI]

### US-1802 Save and reuse project-scoped Import Profiles (with Promote to Global) — P0
Issue [#181](https://github.com/shripathiraman/datamappinggen/issues/181).
As a **BA or admin**, I want to save column-mapping configurations as reusable Import Profiles inside my project and promote proven profiles to Global so that recurring file drops across projects import in seconds.
- Given I have configured sheet, header row, column mappings, and defaults in the Column Mapper, when I click `Save as Import Profile` with a profile name inside Project A, then the profile is stored with `scope = 'project'` and appears in Project A's profile selector. [API][UI]
- Given an `ImportProfile` exists in Project A, when a BA in Project B opens the profile selector, then Project A's private profile is not shown unless promoted. [API][UI]
- Given a saved profile is selected on a new upload where a new column (e.g., `Is_PII`) was added or a required column was renamed, then all matching headers auto-apply and the UI prompts only for the unmatched/missing columns. [API][UI]
- Given an `admin` clicks `Promote to Global` on a project-scoped `ImportProfile` (and no global name conflict exists), then `scope` becomes `'global'` and the profile is selectable across all projects; non-admins receive `403`. [API][UI]

### US-1803 Wide-modal import workflow on `/import` with safe lifecycle guards — P0
Issue [#182](https://github.com/shripathiraman/datamappinggen/issues/182).
As a **BA**, I want the field and mapping import flows on `/import` to open inside centered wide modals triggered from each template section so that template documentation stays accessible and wide preview tables have ample room.
- Given I open `/import` as an `editor` or `admin`, then template downloads (`Excel template`, `CSV template`) and column reference tables are visible immediately at the top of each section, with `Import` (`btn--primary`) as the rightmost button in `.import-template__head .actions`. [UI]
- Given I click `Import` in the Fields or Mappings section, then a centered wide (`960px`) `<Dialog>` opens (`Import catalogue fields` / `Import mappings`), and Hop Mapping Import arranges `Project`, `Flow`, and `Hop` in a compact 3-column grid at the top. [UI]
- Given I select a file, change `Project`/`Flow`/`Hop`, or toggle `Create missing...` inside the import modal, when I close the modal while idle, then no false `"You have unsaved changes"` discard prompt appears (`data-no-dirty`). [UI]
- Given a large file import is actively committing (`busy === "import"`), when I press `Escape` or click the backdrop, then dismissal is blocked or requires explicit confirmation so background job polling and the error-report link are not lost. [UI]
- Given I open `/import` as a `viewer`, then `Import` buttons are hidden and a clear read-only notice explains that templates are downloadable while editors/admins can upload changes. [UI]

### US-1804 Preview commit bar, clickable status filters, and import table polish — P1
Issue [#183](https://github.com/shripathiraman/datamappinggen/issues/183).
As a **BA**, I want the commit CTA and clickable status filters placed above the preview table so that I can filter to `New` or `Update` rows and commit large imports without scrolling past hundreds of rows.
- Given a preview finishes with mixed row statuses, when I view the preview step inside the modal, then `Import N rows` (`btn--primary`) sits in a sticky top bar next to the summary (replacing `Preview` as the primary CTA), and clicking `All`, `New`, `Update`, `Unchanged`, `Skipped`, or `Errors` filters the preview table immediately. [UI]
- Given I toggle `Create missing...` after a preview has already run, then an inline prompt (`"Setting changed — click Preview to re-check"`) explains why the preview needs refreshing. [UI]
- Given a mapping import completes inside the modal, then `"Open this hop's mappings"` appears inside the green `.alert--ok` completion banner rather than below the preview table. [UI]
- Given the template documentation tables and preview rows render, then optional columns without examples display `—` instead of `None`, preview row numbers use `.table__num` (`tabular-nums`), and `/import` shows a skeleton placeholder while loading templates. [UI]

## E19 — Workspace command center & onboarding (MVP2)
Epic issue [#192](https://github.com/shripathiraman/datamappinggen/issues/192).

### US-1901 Role- and state-aware Workspace command center — P1
Issue [#193](https://github.com/shripathiraman/datamappinggen/issues/193).
Milestone: MVP2. Replaces the static placeholder copy on `/` (`HomePage.tsx`) with live workspace metrics, role-based quick actions, interactive scenario cards, and a `.env`-gated, state-aware Admin Sample Data utility.
As a **BA, engineer, tech lead, viewer, or admin**, I want the Workspace home page (`/`) to show live project progress, blockers, and role-relevant shortcuts so that I can resume work or inspect impact immediately upon sign-in.
- Given I am signed in (with or without `display_name` set), when `/` loads, then the header greets `Welcome, {display_name || username}` with no trailing comma, uses active present-tense copy, and clicking the `DataMappingGen` brand mark in the top-left rail navigates to `/`. [UI]
- Given I am an `editor` or `admin`, when I view `/`, then I see primary quick actions (`New project`, `Import spreadsheet`, `Browse catalogue`, `Rules library`, `Impact report`), clickable KPI cards (Projects & Flows, Mapping completeness %, Open questions, Schema drift), and a **Continue working** table of the 5 most recently updated flows with `.table__num` metrics. [API][UI]
- Given I am a `viewer`, when I view `/`, then I see live KPIs, recent flows, and viewer quick actions (`Global search`, `Impact report`, `Export project`) without dead placeholder text or hidden empty sections. [UI]
- Given the 5-scenario section renders on desktop and narrow viewports, then cards use an even responsive grid with clean borders (no double bottom borders or missing column dividers) and link either to matching sample flows (when loaded) or start a new flow from that scenario template. [UI]
- Given `DMG_ENABLE_SAMPLE_DATA=false` in `.env`, when an `admin` views `/`, then the Sample Data utility is hidden; when `DMG_ENABLE_SAMPLE_DATA=true` and `0` non-sample projects exist, it renders as a styled surface card with independent `blueharbor_loaded` and `self_sample_loaded` states, `.alert--ok`/`.alert--error` feedback, and a confirmation `<Dialog>` on `Remove sample data`. [API][UI]
- Given `DMG_ENABLE_SAMPLE_DATA=true` and `>= 1` non-sample project exists, when an `admin` views `/`, then the Sample Data panel automatically tucks into a collapsible utility footer at the bottom of the page. [UI]

---

## E20 — Works on any screen (MVP2, done)
Epic issue [#203](https://github.com/shripathiraman/datamappinggen/issues/203), closed 2026-12-19 with all six stories shipped. Supported screens: tablet (768 px), laptop (1366 px), desktop (1920 px); phones out of scope. **Done means:** no page scrolls sideways at 768, 1366 or 1920 px, and the mapping grid shows at least 15 rows on a 1366x768 laptop.

### US-2001 Menu that fits tablet screens — P0
Issue [#204](https://github.com/shripathiraman/datamappinggen/issues/204).
As **any user**, I want the menu to fold into a menu button on narrow screens so that nothing is hidden off the edge.
- Given a screen under 900 px wide, then the menu shows as one menu button and the page never scrolls sideways. [UI]
- Given I open the menu, then every page link and my user menu are visible and reachable by keyboard. [UI]

### US-2002 Work pages use the whole screen — P0
Issue [#205](https://github.com/shripathiraman/datamappinggen/issues/205).
As a **BA on a big monitor**, I want work pages (flow, catalogue, impact, import) to use the available width so that I see more at once.
- Given a 1920 px screen, then the flow page and mapping grid use the full width; reading pages like Projects may stay narrower. [UI]
- Given any width from 768 to 1920 px, then no page scrolls sideways (checked by US-2006). [UI]

### US-2003 Compact, spreadsheet-like mapping grid — P0
Issue [#206](https://github.com/shripathiraman/datamappinggen/issues/206).
As a **BA**, I want one short line per mapping row so that I can see and edit many rows at once, like Excel.
- Given a 1366x768 laptop, then at least 15 mapping rows are visible without scrolling. [UI]
- Each row shows target field, type, transformation, sources and a status marker on one line; rule, sources and note are edited in a side panel for the selected row. [UI]
- Arrow keys move between rows, Enter edits, Esc cancels, and pasting a column from Excel still fills rows. [UI]
- The header row stays visible while scrolling. [UI]

### US-2004 Flow page puts mappings first — P1
Issue [#207](https://github.com/shripathiraman/datamappinggen/issues/207).
As a **BA**, I want to see mappings without scrolling past buttons and the diagram.
- Given I open a flow on a 1366x768 laptop, then the diagram is a compact strip (collapsible) and the mapping grid starts above the fold. [UI]
- Open questions show as a count badge that opens a list, not a full section above the grid. [UI]

### US-2005 One way to draw a flow — P1
Issue [#208](https://github.com/shripathiraman/datamappinggen/issues/208).
As a **BA**, I want to connect nodes by dragging, with no hidden switch between linear and branching modes.
- Every flow is drawn the same way: node cards with arrows; dragging from one node to another adds a connection. [UI]
- Existing linear and branching flows open with no lost hops or mappings. [API][UI]
- At 768 px the diagram fits or scrolls inside its own box; no arrow points at nothing. [UI]
- Depends on the clickable mockup being approved first.

### US-2006 Layout tests at three screen sizes — P0
Issue [#209](https://github.com/shripathiraman/datamappinggen/issues/209).
As the **product owner**, I want browser tests at tablet, laptop and desktop sizes so that layout breaks are caught before merge.
- Playwright runs key pages at 768, 1366 and 1920 px and fails if any page scrolls sideways. [UI]
- Accessibility (axe) checks also run at 768 px. [UI]

---

## E21 — Open questions redesign (MVP2)
Epic issue [#210](https://github.com/shripathiraman/datamappinggen/issues/210). Follows E9 (answers come mostly from people who log in). An open question means the row is **not mapped**. Later, not in this epic: Excel export/import of questions, in-app notifications, reply threads.

### US-2101 Questions are their own records — P0
Issue [#211](https://github.com/shripathiraman/datamappinggen/issues/211).
As a **BA**, I want each open question to record what was asked, by whom, its status and its answer so that nobody loses why a mapping looks the way it does.
- A question holds text, asked by, asked at, status (Open, Answered, Closed, Won't fix) and answer. [API]
- Closing a question keeps it and its answer as history on the row; it is never deleted by un-ticking. [API][UI]
- Existing flagged rows are migrated to one Open question each, using the row's note as the text. [API]

### US-2102 Ask about a row, hop, flow, field or dataset — P1
Issue [#212](https://github.com/shripathiraman/datamappinggen/issues/212).
As a **BA**, I want to ask a question about a whole hop, flow, catalogue field or dataset so that I don't repeat the same question on every row.
- A question can be attached to a mapping row, a hop, a flow, a catalogue field or a dataset. [API][UI]
- A question on a catalogue field or dataset shows in every flow that uses it. [API][UI]

### US-2103 Owner and due date — P1
Issue [#213](https://github.com/shripathiraman/datamappinggen/issues/213).
As a **BA**, I want to name who should answer and by when so that someone chases it.
- Owner is a user, or free text (for example a team) until that person has an account. [API][UI]
- Each question shows how many days it has been open; overdue ones stand out. [UI]

### US-2104 Open questions block completion — P0
Issue [#214](https://github.com/shripathiraman/datamappinggen/issues/214).
As a **tech lead**, I want rows with open questions to count as not mapped so that 100% complete really means done.
- A mapping row with an Open question does not count as mapped in hop and flow completeness. [API][UI]
- Marking a flow Done while questions are open warns and lists them. [UI]

### US-2105 Questions page — P0
Issue [#215](https://github.com/shripathiraman/datamappinggen/issues/215).
As **any user**, I want one page listing every question so that I can work through them.
- A Questions page lists questions filterable by project, flow, system, owner and status; the home page count links to it. [API][UI]
- Viewers can read questions; editors and admins can ask, answer and close them. [API]

### US-2106 Update Excel/CSV import for question records — P1
Issue [#242](https://github.com/shripathiraman/datamappinggen/issues/242).
As a **BA**, I want bulk Excel/CSV mapping imports to respect question records so that re-importing a spreadsheet never wipes out question history.
- Importing a row with `open_question = true` creates an `Open` question record (using the row's `note` as text, or a default fallback if blank) without duplicating an identical open question. [API]
- Re-importing a row with `open_question = false` or blank never deletes or closes existing questions or history. [API]
- Import template help text explains that `open_question` only adds a new open question and does not close existing ones. [API]

### US-2107 Update Impact Report, sample data and flow cloning for question records — P1
Issue [#243](https://github.com/shripathiraman/datamappinggen/issues/243).
As a **BA**, I want Impact Report, sample data and flow cloning to work with the new question records so that every screen and workflow stays consistent.
- Impact Report reads and filters open questions from the `question` table instead of `mapping.open_question`. [API][UI]
- Sample data loader seeds real `Open` question records instead of boolean flags and cleans them up on sample removal. [API]
- Cloning a flow explicitly defines and applies question handling (start the cloned flow with no copied questions, so review questions belong to their original flow). [API]

### US-2108 Remove legacy mapping.open_question flag and write path — P1
Issue [#244](https://github.com/shripathiraman/datamappinggen/issues/244).
As a **maintainer**, I want to remove the deprecated `mapping.open_question` column and compatibility shim once Epic E21 is complete (Option B cleanup after Option A rollout) so that there is only one source of truth for open questions.
- Remove the deprecated `mapping.open_question` database column via Alembic migration after all readers use the `question` table. [API]
- Remove the writable `MappingRow.open_question` input field and any temporary derived compatibility shim in API responses. [API][UI]
- Verify Impact Report, Home/Workspace, Flow page, Mapping grid, Import, Sample data and Global Search (US-2205) all read directly from `question`. [API][UI]

---

## E22 — Capture and lineage gaps (MVP2)
Epic issue [#226](https://github.com/shripathiraman/datamappinggen/issues/226). Small additions from the 2026-12-19 scope check against the four core needs: capture every data point, map properly, search and lineage reports, discovery. The app stays a mapping tool, not a metadata platform: no data quality tests, collaboration tasks or governance workflows. Build on the laptop while the first real project is mapped, before E9, and let that project reorder them.

### US-2201 Mark sensitive (PII) fields — P1
Issue [#227](https://github.com/shripathiraman/datamappinggen/issues/227).
As a **BA**, I want to flag fields that hold personal or sensitive data so that anyone reading a mapping can see where such data flows.
- A field has a **Sensitive (PII)** yes/no setting, default no, editable in the field dialog by editors. [API][UI]
- The field import template has a `sensitive` column (yes/no); column absent = keep, empty cell = no. Discovered and API-imported fields start as no. [API]
- Sensitive fields show a badge in the catalogue, the mapping grid and the side panel; the catalogue has a "Sensitive only" filter kept in the URL. [UI]
- Flow, dataset, project and impact Excel exports have a Sensitive column. [API]

### US-2202 Allowed values on a field — P2
Issue [#228](https://github.com/shripathiraman/datamappinggen/issues/228).
As a **BA**, I want to record a field's allowed values or code list so that lookup and constant rules have something to point at.
- A field has an optional **Allowed values** text, up to 4,000 characters (for example `A=Active; I=Inactive; D=Deleted`). [API][UI]
- The field import template and dataset export have an `allowed_values` column; column absent = keep. [API]
- The mapping side panel shows allowed values for the target and each source field of the selected row; global search matches the text. [API][UI]

### US-2203 Filter and join note on every hop — P1
Issue [#229](https://github.com/shripathiraman/datamappinggen/issues/229).
As an **engineer**, I want to write the filter and join conditions of a hop so that a DB-to-warehouse mapping says which rows move and how tables are joined.
- Every hop, linear or branching, has optional **Filter** and **Join** text (up to 4,000 characters each), shown above its mapping grid. [API][UI]
- In branching flows the existing connection condition is the Filter, not stored twice. [API]
- Clone copies both notes; flow and project exports show them per hop. [API]
- Reordering or deleting nodes keeps notes on hops that still exist and asks before dropping others (same confirm as mappings). [API][UI]

### US-2204 Source fields not used in a hop — P1
Issue [#230](https://github.com/shripathiraman/datamappinggen/issues/230).
As a **BA**, I want to see which source fields a hop never uses so that a silently dropped column is noticed.
- Each hop shows "N source fields not used" next to its completeness, counting leaf source fields no mapping in that hop uses; clicking lists them. [API][UI]
- The count is information only and does not change completeness. [API]
- Flow Excel export has an "Unused source fields" sheet. [API]

### US-2205 Search inside mapping rules, notes and open questions — P1
Issue [#231](https://github.com/shripathiraman/datamappinggen/issues/231).
As **any user**, I want global search to find text inside mapping rules, notes and open questions so that I can answer "where do we use the FX rate lookup?".
- Global search has a **Mappings** group matching rule, note and open-question text (and hop Filter/Join notes once US-2203 exists). [API]
- Each hit shows project, flow, hop, target path and a snippet; clicking opens the flow at that hop with the row selected. [UI]
- Viewers can search; the existing limit and "more results" flag apply. [API]

### US-2206 Lineage Excel download and end-to-end flow view — P1
Issue [#232](https://github.com/shripathiraman/datamappinggen/issues/232).
As a **tech lead**, I want to download lineage and see a whole flow end to end so that a reviewer gets one sheet, not one per hop.
- The field lineage page has **Download Excel**: one row per lineage step with flow, hop, source system/dataset/field, transformation, rule and target. [API][UI]
- The flow page has an **End-to-end on one sheet** download in its **Export** menu, beside **One sheet per step** (US-801): one row per final-target leaf field with the chain of sources and rules from first node to last; in branching flows each path is a row; unmapped steps show blank. [API][UI]
- Rule and note text is always written as text, never as an Excel formula. [API]

### US-2207 Business name on a field — P2
Issue [#239](https://github.com/shripathiraman/datamappinggen/issues/239). The small, in-app part of a glossary; a full glossary (terms, owners, synonyms, approval) stays out of scope.
As a **BA**, I want to give a field a business name next to its technical name so that people who know the business term can find and read mappings.
- A field has an optional **Business name** (up to 256 characters), editable by editors in the field dialog. [API][UI]
- The field import template and dataset export have a `business_name` column; column absent = keep, empty cell = clear. [API]
- Global and catalogue search match the business name; the catalogue, mapping grid and side panel show it beside the technical name. [API][UI]
- Flow, dataset, project, impact and lineage Excel exports have a Business name column. [API]

### US-2208 Connect two datasets from the lineage page — P2
Issue [#283](https://github.com/shripathiraman/datamappinggen/issues/283). Depends on US-2307. Kept out of E23, whose pages only read data.
As a **BA**, I want to connect two datasets from the lineage page so that I can record a missing link where I notice it.
- Editors and admins have **Connect datasets**: pick a source dataset, a target dataset and a project, with an optional flow name and connection label. Viewers don't see it. [API][UI]
- Columns with matching names are listed as suggestions (US-406). Nothing is mapped until the user confirms each row or the whole list. [API][UI]
- Creating the connection makes one new draft flow with only the confirmed mappings, and opens it. [API][UI]
- If a flow already connects the two datasets, the user is told and can open it instead. [API][UI]

---

## E23 — Lineage diagram (MVP2)
Epic issue [#270](https://github.com/shripathiraman/datamappinggen/issues/270). A picture of the lineage the app already records: dataset cards laid out left to right, joined column to column. Read-only, drawn from saved mappings, no database change. The screen is reused from Shripathi's working prototype of this app; see [ADR-0009](adr/0009-reuse-prototype-lineage-screen.md). Out of scope: owners, tiers, domains, data products, a time filter, and Impact Analysis as a tab here (it has its own page). Creating flows from the diagram is US-2208 in E22. Build order: US-2301 to US-2304, US-2307, US-2309, US-2308, US-2310, US-2305, US-2306, US-2311.

### US-2301 Lineage for a whole dataset — P0
Issue [#271](https://github.com/shripathiraman/datamappinggen/issues/271).
As a **tech lead**, I want lineage for a whole dataset in one request so that I don't have to open every field one by one.
- Given a dataset, then the lineage API returns the upstream and downstream steps of all its fields, in the same step format as field lineage (US-702): flow, hop, source and target field, transformation and rule. [API]
- Only columns that connect to this dataset's fields through mappings are followed; other columns of a neighbouring dataset are not pulled in. [API]
- Every field in the answer carries its nullable, key, sensitive and "missing in source" flags, so cards need no extra request per column. [API]
- Cycles stop at visited fields and are marked, as in US-702. An unknown dataset answers 404; a dataset with no mappings answers with empty lists. [API]
- Given a dataset with 200 mapped fields and 10 hops, then the answer arrives in under 2 seconds. Above 2,000 steps the answer is cut and says so. [API]

### US-2302 Diagram view with dataset cards — P0
Issue [#272](https://github.com/shripathiraman/datamappinggen/issues/272). Depends on US-2301.
As a **tech lead**, I want to see the datasets in a lineage as cards from left to right so that I understand the journey at a glance.
- A dataset page has a **Lineage** button that opens the dataset's lineage page; the existing field lineage page shows the same diagram for one field. [UI]
- Both pages have a **Diagram / Table** switch, open on Diagram, and keep the choice in the URL. The Table view keeps today's upstream and downstream tables. [UI]
- Each dataset appears once, as a card with its name, system and kind. The starting dataset is marked **Start**, its sources sit to the left and its targets to the right. [UI]
- A card lists only the columns that take part in this lineage, with a count. Above 15 it shows the first 15 and **Show N more**; **Show all columns** adds the unmapped ones, muted. Nested fields show their full path. [UI]
- Sensitive and "missing in source" columns show the same badges as in the catalogue. [UI]
- Before the prototype screen is moved over, its drawing code is tried with 50 datasets and 500 lines. If it can't meet US-2306, React Flow is used instead (ADR-0009). [UI]
- With no mappings, the page says so and links to the dataset instead of showing an empty canvas. Viewers can use everything here. [UI]

### US-2303 Column-to-column lines and path highlight — P0
Issue [#273](https://github.com/shripathiraman/datamappinggen/issues/273). Depends on US-2302.
As a **tech lead**, I want to click a column and see its full path so that I can answer "where does this come from and where does it go?" without reading tables.
- Each mapped source and target column pair is joined by a line with an arrow. The same pair mapped in several flows is one line with a count. [UI]
- Clicking a column highlights every column and line upstream and downstream of it and dims the rest. Clicking it again, clicking the background or pressing Escape clears it. [UI]
- The highlighted column is kept in the URL, so a shared link opens the same picture. [UI]
- A line to a column hidden behind **Show N more** ends at that row, never at nothing. [UI]
- A cycle is a dotted line with a **Cycle** label, so its meaning does not rest on colour alone. [UI]

### US-2304 See the rule behind a line — P0
Issue [#274](https://github.com/shripathiraman/datamappinggen/issues/274). Depends on US-2303.
As an **engineer**, I want to click a line and read its rule so that I know how the value is made without leaving the diagram.
- Clicking a line opens the right-side panel with source, target, project, flow, hop, transformation type and rule. [UI]
- When several mappings share the line, the panel lists each one. [UI]
- **Open mapping** goes to that row on the flow page; going back returns to the same diagram with the same column highlighted. [UI]
- A multi-source mapping (for example `concat`) names all its sources in the panel, not only the clicked one. [UI]

### US-2305 Zoom, mini-map and column search — P1
Issue [#275](https://github.com/shripathiraman/datamappinggen/issues/275). Depends on US-2302.
As a **tech lead**, I want to move around a large lineage and jump to a column so that I don't get lost in it.
- The diagram has zoom in, zoom out, the current zoom in percent, and **Fit to screen**. It opens fitted. [UI]
- A mini-map shows the whole lineage and the visible part, and can be hidden. [UI]
- **Find a column** matches column and dataset names; picking a result brings its card into view, opens it if the column is hidden, and highlights the column's path. [UI]
- Scrolling the page past the diagram still works: the wheel zooms only with Ctrl (or Cmd) held. [UI]

### US-2306 Usable on big lineages, by keyboard and on a tablet — P1
Issue [#276](https://github.com/shripathiraman/datamappinggen/issues/276). Depends on US-2303 and US-2305.
As **any user**, I want the diagram to stay quick and reachable without a mouse so that it works on real projects and for everyone.
- Given 50 datasets and 500 lines, then the diagram is drawn within 3 seconds of the answer arriving, and panning stays smooth. [UI]
- When the API cut the answer, a notice says the lineage is incomplete and suggests starting from a single field. [UI]
- Columns, lines and controls can be reached and used by keyboard with a visible focus ring; the Table view is the full text alternative. [UI]
- At 768, 1366 and 1920 px the page does not scroll sideways, and it passes the axe check in light and dark themes. [UI]
- The diagram code loads only when the diagram is opened, so other pages do not get slower. [UI]

### US-2307 Lineage page for all flows, a project or a flow — P0
Issue [#278](https://github.com/shripathiraman/datamappinggen/issues/278). Depends on US-2303.
As a **tech lead**, I want a Lineage page in the main menu so that I see how flows connect without first picking a field.
- Every signed-in user has **Lineage** in the main menu. It opens a page showing all flows as dataset cards, closed to their headers until the user opens the columns. [UI]
- A **Scope** list narrows the page to one project, one flow, one dataset or one field. The scope is kept in the URL. [API][UI]
- The flow page has a **Lineage graph** button that opens this page for that flow. [UI]
- A dataset used by more than one flow appears once, with a **Shared (N flows)** badge. With one flow in scope, hops that belong to other flows are drawn dashed. [API][UI]
- With no flows yet, the page says so and links to Projects. [UI]

### US-2308 Sensitive path, hop labels and layers — P1
Issue [#279](https://github.com/shripathiraman/datamappinggen/issues/279). Depends on US-2307.
As a **tech lead**, I want to switch extra details on and off so that I can read one thing at a time, such as where personal data goes.
- **Highlight sensitive (PII)** marks every line with a sensitive field at either end in red, with the sensitive badge on the column so the meaning does not rest on colour alone. [UI]
- Each hop shows its flow name and mapping progress, for example "7/7", using the same completeness rule as the flow page, including open questions. [API][UI]
- Lines other than `direct` show their transformation type. [UI]
- A **Layers** menu shows or hides columns, links between flows, transformation labels, progress and the sensitive highlight. The choice is kept while the user stays on the page. [UI]

### US-2309 Side panel for datasets, hops and column traces — P1
Issue [#280](https://github.com/shripathiraman/datamappinggen/issues/280). Depends on US-2304 and US-2307.
As a **tech lead**, I want the side panel to explain whatever I click so that I don't have to leave the diagram for details.
- With nothing selected, the panel shows an overview: number of datasets, hops, shared datasets and mappings, a line legend, and lists of shared datasets and flows that jump to them. [UI]
- Clicking a dataset shows its flows, the hops before and after it with progress, and its columns, with links to the dataset and its Impact report. [UI]
- Clicking a hop label shows all its mappings with rules, the fields marked not needed with their reason, the number of open questions, and **Open mapping**. [UI]
- Clicking a column lists its upstream and downstream steps with hop number, flow and rule, and a **Clear trace** button. [UI]

### US-2310 Depth limit and Focus here — P1
Issue [#281](https://github.com/shripathiraman/datamappinggen/issues/281). Depends on US-2307.
As a **tech lead**, I want to limit how far the diagram reaches so that a dataset used everywhere stays readable.
- With a flow, dataset or field in scope, **Depth** offers 1, 2, 3, 5 or all hops in each direction and is kept in the URL. For all flows or a project it is disabled. [API][UI]
- When the depth hides further steps, the last card says that more lineage exists. [API][UI]
- **Focus here** in the dataset panel makes that dataset the scope; the browser's Back button returns to the previous view. [UI]

### US-2312 Full screen lineage diagram — P1
Issue [#302](https://github.com/shripathiraman/datamappinggen/issues/302). Depends on BUG-229.
As a **tech lead**, I want to open the lineage diagram in full screen so that I can read a wide lineage without the rest of the page around it.
- **Full screen** in the zoom bar opens the diagram in a large modal over the page, with the same toolbar, zoom bar, mini-map and side panel. [UI]
- Scope, depth, zoom, opened cards and the highlighted column stay as they are when it opens and closes. [UI]
- Escape first clears the selection or the highlighted column, and closes the modal when nothing is left to clear. A button closes it directly. [UI]
- The focus stays inside the modal and returns to the button after closing. It works at 768, 1366 and 1920 px, in light and dark. [UI]

### US-2313 Overview panel that folds away — P1
Issue [#303](https://github.com/shripathiraman/datamappinggen/issues/303). Depends on BUG-229.
As a **BA**, I want an Overview panel that I can fold away so that I see what the lineage holds, or give the diagram the full width.
- The panel and the diagram share one frame and are equally high; the panel scrolls by itself. [UI]
- With nothing selected, the panel shows the counts, the line legend, the shared datasets with their system and number of flows, and the flows in view with their project and number of hops. [UI]
- A click on a dataset, hop, line or column replaces the overview with its details; closing them brings it back. [UI]
- The panel can be folded away and opened again. It starts open on wide screens and folded on small ones. [UI]
- Selecting something opens a folded panel, so the details are never hidden. [UI]
- It works by keyboard and at 768, 1366 and 1920 px, in light and dark. [UI]

### US-2311 Move cards and reset the layout — P2
Issue [#282](https://github.com/shripathiraman/datamappinggen/issues/282). Depends on US-2302.
As **any user**, I want to drag cards so that I can untangle a crowded picture before sharing my screen.
- Dragging a card moves it and its lines follow. **Reset layout** puts every card back. [UI]
- Positions are kept in this browser, for each scope: reloading the page keeps them, other users and browsers see the automatic layout. No database change. [UI]
- It works by keyboard: Shift and an arrow key on the name of a card. [UI]
