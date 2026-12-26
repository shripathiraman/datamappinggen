---
artifact: prd
version: "0.2"
created: 2026-12-12
status: draft
owner: Shripathi
---

# PRD: DataMappingGen — a generic data mapping hub

> Confidence tags used in this document: **[Certain]** = agreed decision or hard fact, **[Likely]** = strong inference, **[Guessing]** = placeholder that needs validation.

## Read this first: the three biggest risks

1. **[Likely] The tool fails if entering mappings is slower than a spreadsheet.** BAs already capture mappings in Excel. If the grid editor and Excel import are not at least as fast as Excel, people will keep the spreadsheet and the hub will hold stale copies. Bulk import (E5) and the mapping grid (E4) are therefore P0, not polish.
2. **[Likely] Four database engines for auto-discovery in MVP1 is the largest scope risk.** SQL Server and Oracle drivers add container weight and test burden. MVP1 ships Postgres first and adds the other three behind the same interface (US-603). If time runs short, that story is the one to slip, not import or search.
3. **[Likely] Impact analysis is only as good as catalogue reuse.** "Where does this field go?" only works if two flows point at the *same* catalogue field, not two look-alike copies. The UI must make picking an existing field the default and creating a duplicate the exception (US-203, US-206).

## Overview

### Problem Statement

[Likely] Data mappings for integrations, migrations and warehouse loads live in scattered spreadsheets, Confluence pages and people's heads. Each project re-documents the same systems from scratch, the documents go stale after go-live, and when a source field changes nobody can quickly answer "which flows, reports and target systems does this break?". Impact analysis becomes a multi-day manual hunt.

### Solution Summary

[Certain] A standalone web app where BAs and engineers record field-level mappings for **any** data movement using one model:

```
Project → Flow → ordered Nodes (UI | API | DB | File) → Fields → Mappings between adjacent nodes
                         └── each Node points at a Dataset in the System/Dataset catalogue
```

The same model covers all five agreed scenarios:

| # | Scenario | Example node chain |
|---|----------|--------------------|
| 1 | UI → API → DB inside one app | Order screen → POST /orders → orders table |
| 2 | App → App | CRM Customer API → ERP Customer API |
| 3 | Source DB → DWH → Destination DB | OLTP.orders → DWH.fact_orders → Reporting.orders_mart |
| 4 | DB → DB | legacy.customer → new.customer |
| 5 | API → API | Partner webhook payload → internal event API |

Because fields are defined once in the catalogue and reused across flows, chaining mappings gives lineage and impact analysis across projects.

### Target Users and Personas

| Persona | Who | Main job in the tool | What they care about |
|---------|-----|----------------------|----------------------|
| **Priya, Business Analyst** | Writes mapping specs for projects | Create flows, map fields, write transformation rules, export to Excel for sign-off | Speed of entry, Excel in/out, plain-language rules |
| **Ethan, Data/Integration Engineer** | Builds the pipelines and APIs | Auto-discover schemas, check types and nested paths, read rules while coding | Accurate types, nested JSON, no re-keying |
| **Maya, Tech Lead / Architect** | Owns systems across projects | Search lineage, run impact analysis before a change | "What breaks if this column changes?" in minutes |
| **Admin** | Runs the instance | Manage users, back up the DB | One-command install, low maintenance |

## Goals & Success Metrics

### Goals

1. Capture any flow's field mappings in one place, faster than a spreadsheet.
2. Answer "where does this field come from / go to" across all flows in under a minute.
3. Reuse catalogue definitions so each system is documented once.

### Success Metrics

The primary metric is the 5-project target (agreed with Shripathi). A project counts as "mapped" only when **every target-side field in every hop has a mapping or is marked "not needed"** (agreed definition); otherwise the count rewards empty shells. Until the five real projects are named, the [sample projects](sample-projects.md) stand in as placeholders; they do not count towards the metric. Other baselines are not measured yet and must be measured on one real project before MVP1 starts.

| Metric | Current baseline | Target | Timeline |
|--------|------------------|--------|----------|
| Secondary: time to document a 50-field flow (incl. import) | [Guessing] ~1 day in Excel | ≤ 2 hours | MVP1 + 1 month |
| Time to answer an impact question for one field | [Guessing] hours to days | < 1 minute | MVP1 + 1 month |
| **Primary:** real projects fully mapped, one per scenario (1 UI→API→DB, 2 App→App, 3 DB→DWH→DB, 4 DB→DB, 5 API→API) | 0 | **5 projects, all 5 scenarios covered** | First month after MVP1 release |
| Catalogue reuse: fields referenced by > 1 flow | 0% | ≥ 20% of mapped fields | MVP2 |
| Mapping completeness: target fields mapped or marked "not needed" | n/a | 100% for each flow counted in the primary metric | First month after MVP1 release |
| Spreadsheets kept in parallel for documented flows (survey) | [Guessing] all | ≤ 1 in 4 | MVP2 |

### Non-Goals

- Not an ETL tool. It documents mappings; it does not move data or generate pipeline code (MVP1/MVP2).
- Not a data catalogue replacement (Collibra, DataHub, Purview). It holds only what mappings need.
- No data profiling or reading of row data. Auto-discovery reads metadata only.
- No versioning or approval workflow in MVP1 (they come in MVP2).

## User Stories

Full stories with acceptance criteria: [docs/user-stories.md](user-stories.md). Summary by epic:

| Epic | Name | MVP | Stories |
|------|------|-----|---------|
| E1 | Foundation & access | MVP1 | US-101 – US-105 |
| E2 | System & dataset catalogue | MVP1 | US-201 – US-208 |
| E3 | Projects & flows | MVP1 | US-301 – US-305 |
| E4 | Field mapping & transformations | MVP1 | US-401 – US-406, US-106 |
| E5 | Bulk import (Excel/CSV) | MVP1 | US-501 – US-504 |
| E6 | Schema auto-discovery | MVP1 | US-601 – US-606 |
| E7 | Search, lineage & impact | MVP1 | US-701 – US-704 |
| E8 | Excel export | MVP1 | US-801 – US-803 |
| E9 | Shared deployment & SSO | MVP2 | US-901 – US-904 |
| E10 | Change control: versioning & approvals | MVP2 | US-1001 – US-1002 |
| E11 | AI assist (MCP / RAG) | Later | not broken down yet |
| E12 | Tech improvement | MVP1 | US-1201 – US-1202 |
| E13 | Tech debt | MVP1 (US-1304, US-1305 MVP2) | US-1301 – US-1305 |
| E16 | Complex data mapping & branching flows | MVP2 | US-1601 – US-1604 |
| E17 | Reusable transformation & lookup library | MVP2 | US-1701 – US-1704 |
| E18 | Flexible Excel/CSV import & reusable import profiles | MVP2 | US-1801 – US-1804 |
| E19 | Workspace command center & onboarding | MVP2 | US-1901 |
| E20 | Works on any screen (done 2026-12-19) | MVP2 | US-2001 – US-2006 |
| E21 | Open questions redesign | MVP2 | US-2101 – US-2108 |
| E22 | Capture and lineage gaps | MVP2 | US-2201 – US-2208 |
| E23 | Lineage diagram | MVP2 | US-2301 – US-2313 |

## Scope

### In Scope — MVP1 (single laptop)

- [Certain] docker-compose install: `web` (nginx + React build), `api` (FastAPI), `db` (Postgres with pgvector extension enabled, unused in MVP1).
- [Certain] Simple username/password login; admin manages users. Roles: `admin`, `editor`, `viewer` (read-only).
- [Certain] System/Dataset/Field catalogue with nested JSON paths. A system is defined once and can be shared between projects; people see only the systems of their projects (US-903).
- [Certain] Projects, flows, ordered nodes, mappings between adjacent nodes.
- [Certain] Transformation type dropdown (`direct`, `concat`, `lookup`, `constant`, `expression`) plus free-text rule.
- [Certain] Excel/CSV bulk import of fields and mappings with validation preview.
- [Certain] Schema auto-discovery from a connection string: Postgres, SQL Server, Oracle, MySQL. Credentials encrypted at rest; read-only accounts advised.
- [Certain] API field import from a pasted sample JSON payload, an OpenAPI 3 file or a JSON Schema file (added to MVP1 on 2026-12-12, because 3 of the 5 target scenarios have API nodes).
- [Certain] Global search and field lineage / impact view.
- [Certain] Excel export of flows, datasets and projects.
- [Likely] Created/updated by and at on every record (audit stamp, not versioning).

### Out of Scope (MVP1)

- Versioning, history, approvals, sign-off workflow.
- SSO, per-project permissions, multi-tenant hosting.
- Discovery of file schemas (CSV/XML headers) and live API introspection. File fields are entered manually or by Excel import.
- Any engine beyond the four listed databases.
- Running or validating transformation rules against real data.

### In Scope — MVP2 Extensions: Complex Mapping & Reusable Transformation Library (2026-12-16)

In addition to shared deployment, OIDC SSO (`E9`), and versioning/approvals (`E10`), MVP2 extends the core mapping model with:

- **[Certain] Multi-Source (`N:1`) and Multi-Target (`1:N`) Branching Flows (`E16`):** Directed DAG edges (`FlowEdge`) supporting converging sources, diverging targets, and conditional branches while preventing cycles.
- **[Certain] Dedicated Hop Transform Steps (`E16`):** Ordered dataset-level shaping steps (`join`, `filter`, `aggregate`, `split`) attached to a hop, configured in a dedicated Transform Step drawer and summarized as compact badges in `NodeChain`.
- **[Certain] Field-Level `Calculate` & `Rule & Lineage Inspector` (`E16`):** A right slide-over inspector drawer for multi-source formulas (`calculate`), reusable rule binding, and hop-by-hop lineage without widening or cluttering the BA Mapping Grid.
- **[Certain] Project-Scoped Reusable Transformation & Lookup Library (`E17`):** Centralized `MappingRule` and `LookupDefinition` registry (`backend/src/rules/`), project-scoped by default with admin **Promote to Global**, immutable versioning (`v1`, `v2`), non-blocking `"v2 available"` upgrade badges, and full dependency/impact tracking.

### In Scope — MVP2 Extensions: Flexible Excel/CSV Import & `/import` UX Overhaul (`E18`, 2026-12-16)

- **[Certain] Template-Free Column Mapping (`E18`):** Upload `.xlsx`, `.xls`, or `.csv` files with arbitrary headers, select the target worksheet and header row, auto-match known columns, and map remaining columns with sample-row previews before validation.
- **[Certain] Reusable Import Profiles (`E18`):** Save column mappings, sheet/header offsets, and default values as named `ImportProfile` configurations—project-scoped by default (`scope = 'project'`) with admin **Promote to Global** (`scope = 'global'`) for cross-project reuse and graceful header-drift handling.
- **[Certain] Wide-Modal Import Workflow & Preview UX (`E18`):** Replace inline upload stacks on `/import` with centered `960px` `<Dialog>` modals triggered from each template section, featuring sticky top commit bars, clickable status filter tabs (`All`, `New`, `Update`, `Unchanged`, `Skipped`, `Errors`), drag-and-drop file pickers, safe mid-import close guards, and clear `viewer` read-only guidance.

### Scope — MVP2 Extensions: Role- & State-Aware Workspace (`/`) (`E19`, 2026-12-17)

- **[Certain] Live Workspace Command Center (`US-1901`):** Replace static placeholder copy on `/` (`HomePage.tsx`) with live workspace KPIs (projects/flows by status, overall mapping completeness %, open questions count, and `missing_in_source` drift count), a **Continue Working** recent flows table, an **Attention Needed** queue (open questions, schema drift, `"v2 available"` rule updates), and role-tailored quick actions (`editor`/`admin` creation/import shortcuts vs. `viewer` search/impact/export shortcuts).
- **[Certain] Interactive 5-Scenario Cards & `.env`-Controlled Sample Utility (`US-1901`):** Fix `.scenarios` grid/border layout and make scenario cards 1-click flow template starters (or direct links to loaded sample flows). Gate the Admin Sample Data utility behind `DMG_ENABLE_SAMPLE_DATA`, split `blueharbor_loaded` vs. `self_sample_loaded` status flags, require confirmation before removal, and automatically tuck the panel into a collapsible bottom admin utility footer once `>= 1` non-sample project exists.

### Re-plan (2026-12-19): screens first, then shared server, then Open questions

Agreed with Shripathi after the 2026-12-19 review. MVP1 can capture all five scenarios; the gaps are screen layout, speed versus a spreadsheet, and scope drift toward pipeline design.

- **Deferred to Later:** E16 remaining stories (US-1602 – US-1604), E17 and E18 moved to the `Later` milestone. US-1601 (branching flows) stays shipped.
- **Supported screens:** tablet (768 px) is the smallest; laptop (1366 px) and desktop (1920 px). Phones are out of scope.
- **E20 Works on any screen (`#203`):** menu button under 900 px, work pages that use wide screens, a compact one-line mapping grid with a side edit panel, mapping grid above the fold, one drag-to-connect flow diagram, layout tests at 768/1366/1920 px.
- **E21 Open questions redesign (`#210`):** questions become records (text, asked by/at, status Open/Answered/Closed/Won't fix, answer, kept as history), can be asked about a row, hop, flow, catalogue field or dataset, have an owner (user or free-text team) and due date, appear on one Questions page, and **an open question means the row is not mapped**. Answers come mostly from people who log in, so E21 follows E9. Excel round-trip of questions and notifications are Later.
- **Order:** E20 (done) → E22 → E9 → E21 → E10.

### Scope check (2026-12-19): four core needs, not a metadata platform

Shripathi's four needs for v1: every data point captured, proper mapping, search and lineage reports, and a discovery phase. The app is a mapping tool, not an OpenMetadata-style platform.

- **Covered:** one catalogue, limited to the projects that a person can see (US-903), asset discovery (search, catalogue, schema discovery from databases and APIs).
- **Partly covered, kept small:** lineage (field level, from what people map, never from running pipelines), glossary (descriptions, plus a business name per field in US-2207), roles (admin, editor, viewer).
- **Out of scope, stays out:** data quality tests, collaboration tasks and announcements, data-culture insights, governance workflows.
- **E22 Capture and lineage gaps (`#226`):** sensitive (PII) flag, allowed values, filter and join note on every hop, unused source fields, search inside mapping rules and notes, lineage Excel download with an end-to-end flow view, business name per field (US-2207, `#239`). Built while the first real project is mapped, before E9.
- **US-1504 (`#233`):** documented backup and restore in the README, needed before real project data goes in.
- **Discovery phase:** means both getting structures in (schema and API discovery, built) and a **project-start checklist** (interfaces, owners, scope, sign-off). The checklist is planned for MVP3; no issue yet.

### Scope — MVP2 Extension: Lineage diagram (`E23`, 2026-12-22)

Approved by Shripathi on 2026-12-22 as an epic with user stories. Being built since 2026-12-23, after E22.

- **[Certain] In scope (`#270`):** a Diagram / Table switch on the lineage page, dataset cards laid out left to right, column-to-column lines, full-path highlight, the rule behind each line, lineage for a whole dataset, zoom, mini-map and column search.
- **[Certain] Added 2026-12-22 from Shripathi's prototype:** a Lineage page in the main menu for all flows, a project or a flow; shared-dataset badges; the sensitive (PII) path; hop labels with progress; a layers menu; a side panel for datasets, hops and column traces; a depth limit and Focus here (US-2307 – US-2310). Moving cards by hand is US-2311, kept in the browser.
- **[Certain] Kept separate:** creating a flow from the diagram ("Connect assets") changes data, so it is US-2208 in E22 (`#283`), and name matches are only suggestions to confirm.
- **[Certain] Out of scope:** owners, tiers, domains, data products, a time filter, and Impact Analysis as a tab here. The four-core-needs boundary above still holds: lineage comes only from saved mappings.
- **[Certain] Technical choice:** reuse the prototype's lineage screen, with a new FastAPI lineage API and no database change. React Flow is the fallback if the screen is too slow on large lineages. See [ADR-0009](adr/0009-reuse-prototype-lineage-screen.md).
- **[Likely] Timing:** recommended after the first real project is mapped end to end, because the picture is only as good as the mappings behind it. Not decided yet (open question 6), so the build order above is unchanged.

### Future Considerations

- **MVP2:** shared server, SSO (OIDC), project-level roles, versioning and approvals (confirmed 2026-12-12).
- **MVP3:** project-start checklist for the discovery phase: interfaces, owners, scope and sign-off (wanted by Shripathi 2026-12-19).
- **Later:** MCP server exposing catalogue/lineage to agents, RAG with pgvector for semantic field search and mapping suggestions, possibly MCP-UI widgets. Deferred because it adds value only once there is a populated catalogue.

## Solution Design

### Domain model

| Entity | Key attributes | Notes |
|--------|----------------|-------|
| **System** | name, kind (`application`, `database`, `dwh`, `api`, `file`), owner, description | Shared across projects |
| **Dataset** | system_id, name, kind (`table`, `view`, `api_endpoint`, `ui_screen`, `file`, `message`), physical_name | e.g. `dbo.orders`, `POST /orders` |
| **Field** | dataset_id, name, **path**, **parent_field_id**, data_type, length/precision, nullable, is_key, is_array, description, example | Nested: `order.items[].sku` with parent `order.items[]` (see ADR-0002) |
| **Project** | name, description | Grouping for flows; lightweight |
| **Flow** | project_id, name, scenario (1–5 or custom), description, status (`draft`, `done`) | `done` is a label, not an approval |
| **FlowNode** | flow_id, position, node_type (`UI`, `API`, `DB`, `File`), dataset_id, label | Ordered chain |
| **Mapping** | flow_id, source_node_id, target_node_id, target_field_id, source_field_ids[], transform_type (incl. `not_needed`, US-403), rule (the reason when not needed), note, open_question (US-405; a direct row with no sources is kept, unmapped, while it has either) | Only between adjacent nodes |
| **Connection** | name, engine, host, port, database, username, encrypted secret | See ADR-0003 |
| **User** | username, password hash, role (`admin`, `editor`, `viewer`) | See ADR-0004 |
| **ProjectMember** | project, user, role (`viewer`, `editor`, `owner`) | US-903 |
| **SystemProject** | system, project | Which projects see a system (US-903) |
| **FlowEdge** | flow_id, source_node_id, target_node_id, label | Directed hop edge (MVP2); supports `N:1` and `1:N` branching without cycles (ADR-0005) ; `Flow.branching` marks a flow whose hops are its edges |
| **HopNote** | flow_id, source_node_id, target_node_id, filter_text, join_text | US-2203: filter and join note of a hop, in linear and branching flows; a connection's condition (`condition_expr` in the API) is this filter |
| **HopTransformStep** | flow_id, target_node_id, position, step_type (`join`, `filter`, `aggregate`, `split`), step_spec (`JSONB`), summary | Dataset-level operations executed per hop (MVP2; ADR-0005) |
| **MappingRule** | project_id (nullable if global), scope (`project`, `global`), name, rule_type (`calculate`, `lookup`, `concat`, `constant`, `expression`, `split`), description | Project-scoped by default; promotable to `global` by admin (MVP2; ADR-0006) |
| **MappingRuleVersion** | rule_id, version (int), status (`draft`, `published`, `deprecated`), rule_spec (`JSONB`), summary, input_signature, output_signature | Immutable version pinned by `Mapping.rule_version_id` (MVP2; ADR-0006) |
| **ImportProfile** | project_id (nullable if global), scope (`project`, `global`), import_kind (`fields`, `mappings`), name, sheet_selector, header_row, column_map (`JSONB`), defaults (`JSONB`), options (`JSONB`) | Project-scoped by default; promotable to `global` by admin (ADR-0007) |

### Functional Requirements

#### Foundation & access (E1)
- FR-1: The full app starts with `docker compose up` on a laptop with Docker, with no other install.
- FR-2: Users sign in with username and password; unauthenticated requests to the API return 401.
- FR-3: Admins create, deactivate and reset users. Three roles in MVP1: `admin`, `editor`, `viewer`. Viewers can browse, search, view lineage and export, and cannot change anything. Everyone can change their own password, and a password set by an admin must be replaced at the next sign-in (US-905). Since US-903 each project has members (viewer, editor, owner): others don't see the project, its flows or its systems. Admins and users marked "All projects" see every project.
- FR-4: Every record stores created_by, created_at, updated_by, updated_at.

#### Catalogue (E2)
- FR-5: Users create, edit and delete systems, datasets and fields.
- FR-6: Fields support nested paths with dot and `[]` array notation and a parent link; the UI shows them as a tree.
- FR-7: A field or dataset referenced by any mapping cannot be hard-deleted; the user sees the referencing flows.
- FR-8: When adding a node or field, the UI searches existing catalogue entries first.

#### Projects & flows (E3)
- FR-9: Users create projects and flows; a flow can start from one of the five scenario templates or blank.
- FR-10: Users add, reorder and remove nodes; each node references one dataset.
- FR-11: Reordering or removing a node that has mappings warns and lists the mappings that will be removed.

#### Mapping (E4)
- FR-12: For each pair of adjacent nodes, users map every target field from zero or more source fields.
- FR-13: Each mapping has a transform type from the fixed list and an optional free-text rule; `concat`, `lookup`, `constant` and `expression` require a rule.
- FR-14: Target fields can be marked "not needed" with a reason, so completeness can reach 100%.
- FR-15: The grid shows per-node-pair completeness and highlights type or length mismatches as warnings, never blocking.

#### Import (E5)
- FR-16: Users download Excel/CSV templates for fields and for mappings.
- FR-17: Imports show a preview with per-row validation; users commit valid rows and download an error report for the rest.
- FR-18: Re-importing the same rows updates instead of duplicating (match on system + dataset + path).

#### Auto-discovery (E6)
- FR-19: Users save a connection for Postgres, SQL Server, Oracle or MySQL; secrets are encrypted at rest and never returned by the API.
- FR-20: Users test a connection, pick schemas/tables, and import columns as datasets and fields (name, type, length, nullable, PK).
- FR-21: Re-running discovery shows added, removed and changed columns; removed columns are flagged, not deleted.
- FR-22: Discovery reads metadata only (information_schema / system catalogs), never row data.
- FR-22a: Users create an API dataset's fields from a pasted sample JSON payload, an OpenAPI 3 file or a JSON Schema file, with nested paths, a preview, and path-based matching so nothing is duplicated.

#### Search & impact (E7)
- FR-23: One search box finds systems, datasets, fields (by name, path, description) and flows.
- FR-24: For any field, users see upstream and downstream lineage across all flows, following chained mappings.
- FR-25: For any field or dataset, users get an impact list (flows, nodes, mappings) from a dedicated Impact menu or the catalogue and can export it.

#### Export (E8)
- FR-26: Users export a flow, a dataset, or a whole project to .xlsx; the flow export can be re-imported (round trip).

#### Complex Data Mapping & Branching Flows (E16, MVP2)
- FR-27: Users can connect multiple source nodes into one target node (`N:1`) and one source node into multiple target nodes (`1:N`) with optional branch labels/conditions; cyclic edges are rejected (`422`). Adding the first connection to a linear flow keeps its chain hops as explicit edges; branching flows are drawn as a canvas (drag-to-connect, a "Sends data to" checklist per node, and a warning for unconnected nodes).
- FR-28: Users can attach ordered `HopTransformStep` records (`join`, `filter`, `aggregate`, `split`) to any hop via a dedicated Transform Step drawer; each step stores structured `step_spec` parameters and a required plain-English `summary`.
- FR-29: In the Mapping Grid, BAs can pick source fields from any incoming source node of the hop (or named outputs from an `aggregate` step) and author `calculate` formulas in the right-hand **Rule & Lineage Inspector** drawer.
- FR-30: Lineage (`US-702`) and Impact Reports (`US-703`) include fields referenced inside `join` keys, `filter` predicates, `aggregate` group-bys/measures, and `split` routing conditions.

#### Reusable Transformation & Lookup Library (E17, MVP2)
- FR-31: Users can browse, search, create, and edit reusable transformation rules and structured lookup definitions inside a centralized **Rules Library** scoped to their project (`scope = 'project'`).
- FR-32: Reusable lookup definitions bind to a Catalogue `Dataset` (`reference_dataset_id`), match key field, return field, and optional default value, and register that reference dataset in Impact Analysis.
- FR-33: Publishing changes to an existing rule creates an immutable new version (`v2`, `v3`...); existing mappings remain pinned to their selected version and display a non-blocking `"v2 available"` badge with diff preview.
- FR-34: Admins can promote a project-scoped rule to `global` (`Promote to Global`), making it selectable across all projects after uniqueness validation.
- FR-35: Deleting a rule version or reference dataset used by active mappings is blocked (`409`) with a list of referencing projects, flows, and mappings.

#### Flexible Excel/CSV Import & Import Profiles (E18)
- FR-36: Users can inspect any `.xlsx`, `.xls`, or `.csv` file for Catalogue Fields or Flow Mappings, choose the target sheet and 1-based header row, auto-match known columns, and map/ignore remaining headers with sample-row previews before running validation preview.
- FR-37: Users can save a configured column mapping, sheet/header selection, and default field/transform values as a named `ImportProfile` scoped to the active project (`scope = 'project'`), and admins can promote profiles to `global` (`Promote to Global`).
- FR-38: Applying a saved `ImportProfile` auto-matches all aligned headers and pauses on a quick mapping step only when required columns are missing or unfamiliar columns appear in the file.
- FR-39: On `/import`, file upload workflows run inside centered wide (`960px`) `<Dialog>` modals opened from each template section's action bar, featuring top/sticky commit actions, clickable status filter tabs (`All`, `New`, `Update`, `Unchanged`, `Skipped`, `Errors`), safe close guards during active imports, and explicit read-only notices for `viewer` users.

#### Workspace Command Center (`E19` — MVP2)
- FR-40: The Workspace landing page (`/`) displays live workspace summary metrics, the 5 most recently updated flows with completeness progress, an attention queue for unresolved blockers, and role-appropriate quick actions (`editor`/`admin` vs. `viewer`), plus a brand home link on the left rail logo (`/`).
- FR-41: The Admin Sample Data card on `/` is controlled by `DMG_ENABLE_SAMPLE_DATA` (default `true`), tracks `blueharbor_loaded` and `self_sample_loaded` independently, requires a confirmation `<Dialog>` before destructive removal, and automatically collapses into a bottom utility strip once at least one non-sample project exists.

#### Lineage diagram (E23, MVP2)
- FR-42: For any dataset, users see the upstream and downstream lineage of all its fields in one request, with the same cycle handling as field lineage (FR-24).
- FR-43: The lineage page offers a Diagram and a Table view. The diagram shows each dataset once, as a card listing the columns that take part, with sources to the left and targets to the right.
- FR-44: Mapped columns are joined by lines. Clicking a column highlights its full upstream and downstream path; clicking a line shows the project, flow, hop, transformation and rule, and opens the mapping.
- FR-45: Users can zoom, fit the diagram to the screen, use a mini-map and find a column by name. The Table view is the full text alternative.
- FR-46: A Lineage page in the main menu shows all flows, or one project, flow, dataset or field. Datasets used by several flows are shown once and marked as shared.
- FR-47: Users can highlight the path of sensitive fields, see each hop's flow name and mapping progress, and show or hide these details.
- FR-48: A side panel explains the selected dataset, hop, line or column. Users can limit the lineage to a number of hops and refocus it on another dataset.
- FR-49: From the Lineage page, editors can connect two datasets by a new draft flow. Columns alike by name are suggested, and only the ones the user confirms are mapped.

### User Experience

- [Certain] UI follows the **ui-ux-pro-max** skill (nextlevelbuilder/ui-ux-pro-max-skill) and Anthropic's **frontend-design** skill.
- [Likely] Three primary screens: **Catalogue** (tree: system → dataset → fields), **Flow editor** (left-to-right node chain on top, mapping grid for the selected node pair below), **Search & lineage**.
- [Likely] The mapping grid is keyboard-first (tab between cells, type-ahead source picker, paste from Excel), because BAs compare it with Excel.
- WCAG 2.1 AA for contrast, focus states and keyboard navigation.

### Edge Cases

| Scenario | Expected behaviour |
|----------|-------------------|
| Same field name in two datasets | Search and pickers always show `system › dataset › path` |
| Array inside array (`a.b[].c[].d`) | Path accepted; parent chain created for each level |
| Source and target types differ (varchar(50) → varchar(20)) | Warning badge on the mapping, not an error |
| Node reorder breaks adjacency | Warning lists affected mappings; they are deleted only on confirm |
| Re-discovery finds a dropped column that is mapped | Field flagged `missing in source`; mappings kept and highlighted |
| Import row references an unknown system/dataset | Row rejected with reason, unless "create missing" is ticked |
| Lineage loop (A→B in one flow, B→A in another) | Traversal stops at visited fields and shows the cycle |
| Connection credentials wrong / network blocked | Clear error, nothing saved to the catalogue |
| Excel with 10,000+ rows | Import handled in a background job with progress |

## Technical Considerations

### Constraints
- [Certain] Stack: React (Vite, TypeScript), FastAPI (Python 3.12), Postgres 16 + pgvector, docker-compose with separate `web`, `api`, `db` containers. See [ADR-0001](adr/0001-technology-stack.md).
- [Certain] FastAPI code follows [zhanymkanov/fastapi-best-practices](https://github.com/zhanymkanov/fastapi-best-practices): domain-based package layout (`src/catalogue`, `src/flows`, ...), Pydantic schemas per domain, dependencies for validation, async routes, Alembic migrations, ruff.
- [Certain] Idea-to-ship practices from [skills.addy.ie](https://skills.addy.ie): small vertical slices, one story per PR, tests in the same PR.
- [Certain] Testing: **pytest + httpx** for unit and API tests; **Playwright** for UI and end-to-end flows. Each story's acceptance criteria become tests.
- [Likely] Must run on a Windows laptop via Docker Desktop. SQL Server and Oracle drivers must work inside the Linux `api` container (pyodbc/msodbcsql or pymssql; python-oracledb thin mode).

### Integration Points
- Source databases for auto-discovery (read-only metadata queries).
- MVP2: an OIDC identity provider for SSO.

### Data Requirements
- [Likely] Scale target for MVP1: 50 systems, 2,000 datasets, 100,000 fields, 500 flows, 50,000 mappings on one laptop.
- Search responds in < 1 s at that scale (Postgres full-text + trigram index).
- Lineage for one field returns in < 2 s up to 10 hops. Lineage for a dataset with 200 mapped fields meets the same limit (US-2301).
- Backups: documented `pg_dump` backup and restore in the [README](../README.md#back-up-and-restore-us-1504) (US-1504); data lives in a named Docker volume.
- Credentials encrypted with a key supplied by environment variable. See [ADR-0003](adr/0003-credential-storage.md).

### Non-functional requirements

| Area | Requirement |
|------|-------------|
| Install | First `docker compose up` to login page in ≤ 5 minutes on a typical laptop |
| Performance | Grid of 500 mappings renders and scrolls smoothly; API p95 < 300 ms for CRUD |
| Security | Passwords hashed (argon2/bcrypt); secrets encrypted; OWASP top-10 basics; no row data read |
| Accessibility | WCAG 2.1 AA |
| Reliability | No data loss on container restart (named volume); migrations run automatically on start |
| Portability | Same images run on a laptop (MVP1) and a shared server (MVP2) |
| Observability | Structured JSON logs from the API; `/health` endpoint |

## Agent Execution Contract

[Likely] Stories will be picked up from GitHub issues by engineers or coding agents who were not in the planning conversation.

### Authoritative Sources
1. Acceptance criteria in the GitHub issue / [user-stories.md](user-stories.md) decide *behaviour*.
2. ADRs in [docs/adr/](adr/) decide *technical choices*.
3. This PRD decides *scope*. If a story conflicts with scope here, the PRD wins and the conflict is escalated.

### Do Not Touch
- Do not add versioning, approvals, SSO or AI features in MVP1 stories.
- Do not read row data from source databases.
- Do not return or log decrypted connection secrets.
- Do not change the domain model in a way that breaks ADR-0002 without a new ADR.

### Requirement Verification
Every story is done when its acceptance criteria pass as automated tests (pytest/httpx for API rules, Playwright for UI flows) in CI, and the PR is reviewed by Shripathi.

### Stop and Escalate (owner: Shripathi)
- An acceptance criterion is ambiguous or contradicts another story.
- A change needs a new dependency with a non-permissive licence, or a new container.
- A database driver cannot run in the `api` container.
- Performance targets above cannot be met with the current model.

## Dependencies & Risks

### Dependencies
| Dependency | Owner | Status |
|------------|-------|--------|
| Docker Desktop on user laptops | Users / IT | [Guessing] available |
| Read-only DB accounts for discovery | Source system owners | Not requested yet |
| One real project to measure baselines | Shripathi | Not chosen yet |
| OIDC provider for MVP2 | IT | Not identified |

### Risks
| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|------------|
| Entry slower than Excel, users keep spreadsheets | Medium | High | Excel import/export round trip, keyboard-first grid, paste support |
| SQL Server / Oracle drivers bloat or break the container | Medium | Medium | Postgres first; drivers isolated behind one interface; US-603 can slip |
| Duplicate catalogue entries kill impact analysis | High | High | Search-first pickers, duplicate warning on create, merge later |
| Laptop-only MVP1 creates data silos per user | High | Medium | Export/import round trip; move to shared server in MVP2 quickly |
| 3 of the 5 target scenarios (1, 2, 5) have UI/API nodes | High | Medium | API field import from sample JSON / OpenAPI / JSON Schema (US-606); UI screens via Excel import (US-502) |
| Corporate laptops block Docker or DB ports | Medium | High | Confirm with IT before MVP1 rollout |
| Credential key lost → saved connections unusable | Low | Low | Documented; connections can be re-entered, catalogue unaffected |

## Timeline & Milestones

Dates are not committed. Order of delivery:

| Phase | Content | Exit criteria |
|-------|---------|---------------|
| M0 Foundation | E1 (compose, auth, CI) | Login works, CI green with pytest + Playwright smoke |
| M1 Model | E2, E3, E4 | A scenario-3 flow can be built and mapped by hand |
| M2 Speed | E5, E8, E6 (Postgres) | Round trip Excel import → edit → export |
| M3 Insight | E7, US-603 | Impact question answered in < 1 min on seeded data |
| **MVP1 release** | M0–M3 | Baselines measured; first of the 5 scenario projects started |
| **MVP2** | E20 (done), E22, E9, E21, E10 (re-planned 2026-12-19); E23 lineage diagram (right after E22) | Usable at 768–1920 px; PII, hop filters and lineage export in place; running on shared server with SSO; open questions owned and answered in the app; versioning and approvals |

## Open Questions

| # | Question | Owner | Status |
|---|----------|-------|--------|
| 1 | Is `Project` needed as an entity, or is a tag on Flow enough? | Shripathi | **Resolved 2026-12-12:** own record |
| 2 | Are versioning and approvals in MVP2 or later? | Shripathi | **Resolved 2026-12-12:** MVP2 |
| 3 | Do we need a `viewer` role in MVP1? | Shripathi | **Resolved 2026-12-12:** yes, roles are admin, editor, viewer |
| 4 | Which 5 real projects (one per scenario) will we map in the first month? | Shripathi | Open. [Sample projects](sample-projects.md) are placeholders until then |
| 5 | Should OpenAPI / JSON Schema import come in MVP2? | Shripathi | **Resolved 2026-12-12:** MVP1 (US-606) |
| 6 | When do we build the lineage diagram (E23): now, or after the first real project is mapped? | Shripathi | Resolved 2026-12-22: now, right after E22 |

## Appendix

### Related Documents
- [User stories](user-stories.md)
- [ADR-0001 Technology stack](adr/0001-technology-stack.md)
- [ADR-0002 Nested field data model](adr/0002-nested-field-model.md)
- [ADR-0003 Credential storage for auto-discovery](adr/0003-credential-storage.md)
- [ADR-0004 Authentication: simple login, then SSO](adr/0004-authentication.md)
- [ADR-0005 Complex flow graph and transform steps](adr/0005-complex-flow-graph-and-transform-steps.md)
- [ADR-0006 Reusable rules, lookups, and versioning](adr/0006-reusable-rules-lookups-and-versioning.md)
- [ADR-0007 Flexible import profiles and modal UX](adr/0007-flexible-import-profiles-and-modal-ux.md)
- [ADR-0008 React Flow for the lineage diagram](adr/0008-lineage-diagram-library.md) (superseded)
- [ADR-0009 Reuse the prototype lineage screen](adr/0009-reuse-prototype-lineage-screen.md)
- [GitHub issue plan](github-issue-plan.md)
- [Sample projects, one per scenario](sample-projects.md)

### Revision History
| Version | Date | Change |
|---------|------|--------|
| 0.1 | 2026-12-12 | First draft |
| 0.2 | 2026-12-12 | Open questions resolved: Project entity, viewer role, versioning/approvals in MVP2, API field import in MVP1; sample projects added |
| 0.3 | 2026-12-14 | E12 Tech improvement epic (#62) added with US-1201 collapsible sidebar (#64) and US-1202 light/dark/system theme (#66), both P2 |
| 0.4 | 2026-12-15 | E13 Tech debt epic (#99) added with US-1301 – US-1305 (#100–#104); login rate limiting and delete audit log are MVP2 |
| 0.5 | 2026-12-16 | MVP2 extensions added: E16 (Complex data mapping & branching flows, US-1601 – US-1604, FR-27–FR-30, `FlowEdge`, `HopTransformStep`) and E17 (Reusable transformation & lookup library, US-1701 – US-1704, FR-31–FR-35, `MappingRule`, `MappingRuleVersion`) |
| 0.6 | 2026-12-16 | MVP2 extension added: E18 (Flexible Excel/CSV import & reusable import profiles, US-1801 – US-1804, FR-36–FR-39, `ImportProfile`, ADR-0007) |
| 0.7 | 2026-12-17 | Added MVP2 extension: E19 / US-1901 (role- & state-aware Workspace command center & onboarding, FR-40–FR-41) |
| 0.9 | 2026-12-19 | Re-plan: E16 (rest), E17, E18 deferred to Later; added E20 Works on any screen (#203) and E21 Open questions redesign (#210); phones out of scope; open question = not mapped; order E20 → E9 → E21 → E10 |
| 1.0 | 2026-12-19 | Scope check against the four core needs: E20 done; added E22 Capture and lineage gaps (#226, US-2201 – US-2206) and US-1504 backup and restore (#233); OpenMetadata-style features out of scope; project-start checklist planned for MVP3; order E20 → E22 → E9 → E21 → E10 |
| 1.2 | 2026-12-20 | Added E21 impact & cleanup stories: US-2106 (#242, import), US-2107 (#243, impact/sample/clone), and US-2108 (#244, remove legacy `mapping.open_question` flag after Option A rollout) |
| 1.3 | 2026-12-22 | Added E23 Lineage diagram (#270, US-2301 – US-2306, FR-42–FR-45, ADR-0008); build timing is open question 6 |
| 1.4 | 2026-12-22 | E23 extended from Shripathi's prototype: US-2307 – US-2311 (#278–#282), FR-46–FR-48; US-2208 Connect two datasets (#283) added to E22 as Later; ADR-0009 replaces ADR-0008 |
| 1.5 | 2026-12-23 | US-2208 Connect two datasets (#283) and US-2311 Move cards (#282) moved from Later to MVP2; FR-49 |
| 1.1 | 2026-12-19 | Added US-2207 Business name on a field (#239) to E22, the glossary-lite step from the OpenMetadata comparison |
| 0.8 | 2026-12-18 | US-1601 review: FR-27 now keeps a linear flow's chain when the first connection is added, and specifies the branching flow canvas, Connections checklist and unconnected-node warning |
