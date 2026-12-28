# GitHub issue plan

**Status (2026-12-19):** issue states below were synced with GitHub on 2026-12-19. Planned stories without GitHub issues yet: `US-901`–`US-904` (E9), `US-1001`–`US-1002` (E10), and `US-1203` (E12).

## Structure

- **Milestones:** `MVP1`, `MVP2`, `Later`.
- **Epic issues:** one per epic (E1–E23), label `type:epic`. Each story is attached as a GitHub **sub-issue** of its epic, so the epic shows a progress bar.
- **Story issues:** one per user story, label `type:story`, plus `epic:E<n>` and `priority:P0|P1|P2`. Title = `US-xxx <story name>`. Body = story statement, acceptance criteria as a checklist, test type, links to PRD and relevant ADR.
- **Labels:** `type:epic`, `type:story`, `epic:E1` … `epic:E23`, `priority:P0`, `priority:P1`, `priority:P2`, `needs-decision` (for scope not yet confirmed; currently unused).
- **Definition of done** (in every story): AC automated as pytest/httpx or Playwright tests, CI green, PR links the issue with `Closes #n`.
- **Not included:** a GitHub Projects board. It can only be created through GitHub's GraphQL API, which this environment cannot use. You can add one in the GitHub UI in a minute and filter by milestone.

## Epics

| Epic | Name | Milestone | Stories | Issue | Status |
|---|---|---|---|---|---|
| E1 | Foundation & access | MVP1 | 5 | [#2](https://github.com/shripathiraman/datamappinggen/issues/2) | Closed |
| E2 | System & dataset catalogue | MVP1 | 8 | [#9](https://github.com/shripathiraman/datamappinggen/issues/9) | Closed |
| E3 | Projects & flows | MVP1 | 5 | [#16](https://github.com/shripathiraman/datamappinggen/issues/16) | Closed |
| E4 | Field mapping & transformations | MVP1 | 6 | [#22](https://github.com/shripathiraman/datamappinggen/issues/22) | Closed |
| E5 | Bulk import from Excel/CSV | MVP1 | 4 | [#29](https://github.com/shripathiraman/datamappinggen/issues/29) | Closed |
| E6 | Schema auto-discovery | MVP1 | 6 | [#35](https://github.com/shripathiraman/datamappinggen/issues/35) | Closed |
| E7 | Search, lineage & impact | MVP1 | 6 | [#41](https://github.com/shripathiraman/datamappinggen/issues/41) | Closed |
| E8 | Excel export | MVP1 | 3 | [#45](https://github.com/shripathiraman/datamappinggen/issues/45) | Closed |
| E9 | Shared deployment & SSO | MVP2 | 4 | [#49](https://github.com/shripathiraman/datamappinggen/issues/49) | Open |
| E10 | Change control: versioning & approvals | MVP2 | 2 | [#50](https://github.com/shripathiraman/datamappinggen/issues/50) | Open |
| E11 | AI assist | Later | 0 | [#51](https://github.com/shripathiraman/datamappinggen/issues/51) | Open |
| E12 | Tech improvement | MVP1 | 3 | [#62](https://github.com/shripathiraman/datamappinggen/issues/62) | Closed |
| E13 | Tech debt | MVP1 | 2 | [#99](https://github.com/shripathiraman/datamappinggen/issues/99) | Closed |
| E14 | Sample data | MVP1 | 8 | [#128](https://github.com/shripathiraman/datamappinggen/issues/128) | Closed |
| E15 | Tech debt (MVP2) | MVP2 | 4 | [#151](https://github.com/shripathiraman/datamappinggen/issues/151) | Open |
| E16 | Complex data mapping & branching flows | Later | 4 | [#166](https://github.com/shripathiraman/datamappinggen/issues/166) | Open |
| E17 | Reusable transformation & lookup library | Later | 4 | [#167](https://github.com/shripathiraman/datamappinggen/issues/167) | Open |
| E18 | Flexible Excel/CSV import & reusable import profiles | Later | 4 | [#179](https://github.com/shripathiraman/datamappinggen/issues/179) | Open |
| E19 | Workspace command center & onboarding | MVP2 | 1 | [#192](https://github.com/shripathiraman/datamappinggen/issues/192) | Closed |
| E20 | Works on any screen | MVP2 | 6 | [#203](https://github.com/shripathiraman/datamappinggen/issues/203) | Closed |
| E21 | Open questions redesign | MVP2 | 8 | [#210](https://github.com/shripathiraman/datamappinggen/issues/210) | Open |
| E22 | Capture and lineage gaps | MVP2 | 8 | [#226](https://github.com/shripathiraman/datamappinggen/issues/226) | Closed |
| E23 | Lineage diagram | MVP2 | 11 | [#270](https://github.com/shripathiraman/datamappinggen/issues/270) | Closed |

## Story issues

| Issue title | Epic | Priority | Milestone | Issue | Status |
|---|---|---|---|---|---|
| US-101 Run the app with one command | E1 Foundation & access | P0 | MVP1 | [#3](https://github.com/shripathiraman/datamappinggen/issues/3) | Closed |
| US-102 Sign in and out | E1 Foundation & access | P0 | MVP1 | [#4](https://github.com/shripathiraman/datamappinggen/issues/4) | Closed |
| US-103 Manage users | E1 Foundation & access | P0 | MVP1 | [#5](https://github.com/shripathiraman/datamappinggen/issues/5) | Closed |
| US-104 Audit stamps on every record | E1 Foundation & access | P1 | MVP1 | [#6](https://github.com/shripathiraman/datamappinggen/issues/6) | Closed |
| US-105 CI pipeline | E1 Foundation & access | P0 | MVP1 | [#7](https://github.com/shripathiraman/datamappinggen/issues/7) | Closed |
| US-106 Load sample data | E14 Sample data | P2 | MVP1 | [#8](https://github.com/shripathiraman/datamappinggen/issues/8) | Closed |
| US-201 Manage systems | E2 System & dataset catalogue | P0 | MVP1 | [#10](https://github.com/shripathiraman/datamappinggen/issues/10) | Closed |
| US-202 Manage datasets | E2 System & dataset catalogue | P0 | MVP1 | [#11](https://github.com/shripathiraman/datamappinggen/issues/11) | Closed |
| US-203 Manage fields | E2 System & dataset catalogue | P0 | MVP1 | [#12](https://github.com/shripathiraman/datamappinggen/issues/12) | Closed |
| US-204 Nested JSON fields | E2 System & dataset catalogue | P0 | MVP1 | [#13](https://github.com/shripathiraman/datamappinggen/issues/13) | Closed |
| US-205 See where a field is used | E2 System & dataset catalogue | P0 | MVP1 | [#14](https://github.com/shripathiraman/datamappinggen/issues/14) | Closed |
| US-206 Browse and filter the catalogue | E2 System & dataset catalogue | P1 | MVP1 | [#15](https://github.com/shripathiraman/datamappinggen/issues/15) | Closed |
| US-207 Catalogue tree view and side inspector | E2 System & dataset catalogue | P1 | MVP1 | [#155](https://github.com/shripathiraman/datamappinggen/issues/155) | Closed |
| US-208 Return to catalogue from detail, impact and lineage pages | E2 System & dataset catalogue | P1 | MVP1 | [#156](https://github.com/shripathiraman/datamappinggen/issues/156) | Closed |
| US-301 Manage projects | E3 Projects & flows | P0 | MVP1 | [#17](https://github.com/shripathiraman/datamappinggen/issues/17) | Closed |
| US-302 Create a flow from a scenario template | E3 Projects & flows | P0 | MVP1 | [#18](https://github.com/shripathiraman/datamappinggen/issues/18) | Closed |
| US-303 Manage nodes in a flow | E3 Projects & flows | P0 | MVP1 | [#19](https://github.com/shripathiraman/datamappinggen/issues/19) | Closed |
| US-304 Flow diagram | E3 Projects & flows | P1 | MVP1 | [#20](https://github.com/shripathiraman/datamappinggen/issues/20) | Closed |
| US-305 Clone a flow | E3 Projects & flows | P2 | MVP1 | [#21](https://github.com/shripathiraman/datamappinggen/issues/21) | Closed |
| US-401 Map fields between adjacent nodes | E4 Field mapping & transformations | P0 | MVP1 | [#23](https://github.com/shripathiraman/datamappinggen/issues/23) | Closed |
| US-402 Transformation type and rule | E4 Field mapping & transformations | P0 | MVP1 | [#24](https://github.com/shripathiraman/datamappinggen/issues/24) | Closed |
| US-403 Completeness and "not needed" | E4 Field mapping & transformations | P0 | MVP1 | [#25](https://github.com/shripathiraman/datamappinggen/issues/25) | Closed |
| US-404 Type and length mismatch warnings | E4 Field mapping & transformations | P1 | MVP1 | [#26](https://github.com/shripathiraman/datamappinggen/issues/26) | Closed |
| US-405 Notes and open questions on mappings | E4 Field mapping & transformations | P1 | MVP1 | [#27](https://github.com/shripathiraman/datamappinggen/issues/27) | Closed |
| US-406 Suggest mappings by name | E4 Field mapping & transformations | P2 | MVP1 | [#28](https://github.com/shripathiraman/datamappinggen/issues/28) | Closed |
| US-501 Download import templates | E5 Bulk import from Excel/CSV | P0 | MVP1 | [#30](https://github.com/shripathiraman/datamappinggen/issues/30) | Closed |
| US-502 Import catalogue fields | E5 Bulk import from Excel/CSV | P0 | MVP1 | [#31](https://github.com/shripathiraman/datamappinggen/issues/31) | Closed |
| US-503 Import mappings | E5 Bulk import from Excel/CSV | P0 | MVP1 | [#32](https://github.com/shripathiraman/datamappinggen/issues/32) | Closed |
| US-504 Import error report | E5 Bulk import from Excel/CSV | P1 | MVP1 | [#34](https://github.com/shripathiraman/datamappinggen/issues/34) | Closed |
| US-601 Save a database connection securely | E6 Schema auto-discovery | P0 | MVP1 | [#36](https://github.com/shripathiraman/datamappinggen/issues/36) | Closed |
| US-602 Discover tables and columns (Postgres) | E6 Schema auto-discovery | P0 | MVP1 | [#37](https://github.com/shripathiraman/datamappinggen/issues/37) | Closed |
| US-603 Support SQL Server, Oracle and MySQL | E6 Schema auto-discovery | P1 | MVP1 | [#38](https://github.com/shripathiraman/datamappinggen/issues/38) | Closed |
| US-604 Re-discover and show drift | E6 Schema auto-discovery | P1 | MVP1 | [#39](https://github.com/shripathiraman/datamappinggen/issues/39) | Closed |
| US-605 Test connection and read-only advice | E6 Schema auto-discovery | P1 | MVP1 | [#40](https://github.com/shripathiraman/datamappinggen/issues/40) | Closed |
| US-606 Import API fields from sample JSON, OpenAPI or JSON Schema | E6 Schema auto-discovery | P0 | MVP1 | [#55](https://github.com/shripathiraman/datamappinggen/issues/55) | Closed |
| US-701 Global search | E7 Search, lineage & impact | P0 | MVP1 | [#42](https://github.com/shripathiraman/datamappinggen/issues/42) | Closed |
| US-702 Field lineage | E7 Search, lineage & impact | P0 | MVP1 | [#43](https://github.com/shripathiraman/datamappinggen/issues/43) | Closed |
| US-703 Impact report | E7 Search, lineage & impact | P0 | MVP1 | [#44](https://github.com/shripathiraman/datamappinggen/issues/44) | Closed |
| US-704 Impact report menu and hub page | E7 Search, lineage & impact | P1 | MVP1 | [#115](https://github.com/shripathiraman/datamappinggen/issues/115) | Closed |
| US-705 Aggregate impact and lineage for parent object fields | E7 Search, lineage & impact | P1 | MVP1 | [#135](https://github.com/shripathiraman/datamappinggen/issues/135) | Closed |
| US-706 Flow-level impact report | E7 Search, lineage & impact | P2 | MVP1 | [#136](https://github.com/shripathiraman/datamappinggen/issues/136) | Closed |
| US-801 Export a flow | E8 Excel export | P0 | MVP1 | [#46](https://github.com/shripathiraman/datamappinggen/issues/46) | Closed |
| US-802 Export a dataset | E8 Excel export | P1 | MVP1 | [#47](https://github.com/shripathiraman/datamappinggen/issues/47) | Closed |
| US-803 Export a whole project | E8 Excel export | P1 | MVP1 | [#48](https://github.com/shripathiraman/datamappinggen/issues/48) | Closed |
| US-901 Deploy on a shared server | E9 Shared deployment & SSO | P0 | MVP2 | — | Not created |
| US-902 Single sign-on (OIDC) | E9 Shared deployment & SSO | P0 | MVP2 | — | Not created |
| US-903 Project members and project access | E9 Shared deployment & SSO | P1 | MVP3 | — | [#314](https://github.com/shripathiraman/datamappinggen/issues/314) |
| US-906 Show each user's projects on the Users page | E9 Shared deployment & SSO | P2 | MVP3 | US-903 | [#315](https://github.com/shripathiraman/datamappinggen/issues/315) |
| US-904 Import laptop data into the shared server | E9 Shared deployment & SSO | P1 | MVP2 | — | Not created |
| US-1001 Mapping history | E10 Change control: versioning & approvals | P1 | MVP2 | — | Not created |
| US-1002 Review and sign-off | E10 Change control: versioning & approvals | P2 | MVP2 | — | Not created |
| US-1201 Collapse and expand the sidebar | E12 Tech improvement | P2 | MVP1 | [#64](https://github.com/shripathiraman/datamappinggen/issues/64) | Closed |
| US-1202 Choose light, dark or system theme | E12 Tech improvement | P2 | MVP1 | [#66](https://github.com/shripathiraman/datamappinggen/issues/66) | Closed |
| US-1203 Right-side detail drawer with unsaved-changes guard and record pagination | E12 Tech improvement | P2 | MVP1 | — | Not created |
| US-1301 Build the app without a .env file | E13 Tech debt | P1 | MVP1 | [#100](https://github.com/shripathiraman/datamappinggen/issues/100) | Closed |
| US-1303 Cap the dataset list when a system delete is blocked | E13 Tech debt | P2 | MVP1 | [#102](https://github.com/shripathiraman/datamappinggen/issues/102) | Closed |
| US-1501 Move the web image back to nginx stable | E15 Tech debt (MVP2) | P2 | MVP2 | [#101](https://github.com/shripathiraman/datamappinggen/issues/101) | Open |
| US-1502 Limit repeated failed sign-ins | E15 Tech debt (MVP2) | P1 | MVP2 | [#103](https://github.com/shripathiraman/datamappinggen/issues/103) | Open |
| US-1503 Keep an audit log of deletes | E15 Tech debt (MVP2) | P1 | MVP2 | [#104](https://github.com/shripathiraman/datamappinggen/issues/104) | Open |
| US-1504 Back up and restore the laptop database | E15 Tech debt (MVP2) | P0 | MVP2 | [#233](https://github.com/shripathiraman/datamappinggen/issues/233) | Closed |
| US-1401 Sample field metadata, sizes and mismatch warnings | E14 Sample data | P1 | MVP1 | [#129](https://github.com/shripathiraman/datamappinggen/issues/129) | Closed |
| US-1402 Sample mapping notes and open questions | E14 Sample data | P1 | MVP1 | [#130](https://github.com/shripathiraman/datamappinggen/issues/130) | Closed |
| US-1403 Draft sample flow with partial completeness and name-match suggestions | E14 Sample data | P1 | MVP1 | [#131](https://github.com/shripathiraman/datamappinggen/issues/131) | Closed |
| US-1404 Cross-flow and multi-project sample dataset reuse | E14 Sample data | P1 | MVP1 | [#132](https://github.com/shripathiraman/datamappinggen/issues/132) | Closed |
| US-1405 Sample file and view dataset kinds | E14 Sample data | P2 | MVP1 | [#133](https://github.com/shripathiraman/datamappinggen/issues/133) | Closed |
| US-1406 Sample project for DataMappingGen UI -> API -> DB | E14 Sample data | P2 | MVP1 | [#141](https://github.com/shripathiraman/datamappinggen/issues/141) | Closed |
| US-1407 Clean up all sample catalogue and project data on remove | E14 Sample data | P1 | MVP1 | [#148](https://github.com/shripathiraman/datamappinggen/issues/148) | Closed |
| US-1601 Multi-source (N:1) and multi-target (1:N) flow topologies | E16 Complex data mapping & branching flows | P0 | MVP2 | [#168](https://github.com/shripathiraman/datamappinggen/issues/168) | Closed |
| US-1602 Dedicated hop transform steps (Join, Filter, Aggregate, Split) | E16 Complex data mapping & branching flows | P0 | Later | [#169](https://github.com/shripathiraman/datamappinggen/issues/169) | Open |
| US-1603 Field-level Calculate and Rule & Lineage Inspector drawer | E16 Complex data mapping & branching flows | P0 | Later | [#170](https://github.com/shripathiraman/datamappinggen/issues/170) | Open |
| US-1604 Step-level dependency tracking in Lineage & Impact reports | E16 Complex data mapping & branching flows | P1 | Later | [#171](https://github.com/shripathiraman/datamappinggen/issues/171) | Open |
| US-1701 Project-scoped reusable transformation rules | E17 Reusable transformation & lookup library | P0 | Later | [#173](https://github.com/shripathiraman/datamappinggen/issues/173) | Closed |
| US-1702 Reusable structured lookup definitions | E17 Reusable transformation & lookup library | P0 | Later | [#174](https://github.com/shripathiraman/datamappinggen/issues/174) | Open |
| US-1703 Rule versioning and non-blocking upgrade notifications | E17 Reusable transformation & lookup library | P1 | Later | [#176](https://github.com/shripathiraman/datamappinggen/issues/176) | Open |
| US-1704 Promote project rule to Global and dependency delete guards | E17 Reusable transformation & lookup library | P1 | Later | [#177](https://github.com/shripathiraman/datamappinggen/issues/177) | Open |
| US-1801 Column-mapped import for non-standard Excel/CSV files (Fields & Mappings) | E18 Flexible Excel/CSV import & reusable import profiles | P0 | Later | [#180](https://github.com/shripathiraman/datamappinggen/issues/180) | Open |
| US-1802 Save and reuse project-scoped Import Profiles (with Promote to Global) | E18 Flexible Excel/CSV import & reusable import profiles | P0 | Later | [#181](https://github.com/shripathiraman/datamappinggen/issues/181) | Open |
| US-1803 Wide-modal import workflow on `/import` with safe lifecycle guards | E18 Flexible Excel/CSV import & reusable import profiles | P0 | Later | [#182](https://github.com/shripathiraman/datamappinggen/issues/182) | Open |
| US-1804 Preview commit bar, clickable status filters, and import table polish | E18 Flexible Excel/CSV import & reusable import profiles | P1 | Later | [#183](https://github.com/shripathiraman/datamappinggen/issues/183) | Open |
| US-1901 Role- and state-aware Workspace command center | E19 Workspace command center & onboarding | P1 | MVP2 | [#193](https://github.com/shripathiraman/datamappinggen/issues/193) | Closed |
| US-2001 Menu that fits tablet screens | E20 Works on any screen | P0 | MVP2 | [#204](https://github.com/shripathiraman/datamappinggen/issues/204) | Closed |
| US-2002 Work pages use the whole screen | E20 Works on any screen | P0 | MVP2 | [#205](https://github.com/shripathiraman/datamappinggen/issues/205) | Closed |
| US-2003 Compact, spreadsheet-like mapping grid | E20 Works on any screen | P0 | MVP2 | [#206](https://github.com/shripathiraman/datamappinggen/issues/206) | Closed |
| US-2004 Flow page puts mappings first | E20 Works on any screen | P1 | MVP2 | [#207](https://github.com/shripathiraman/datamappinggen/issues/207) | Closed |
| US-2005 One way to draw a flow | E20 Works on any screen | P1 | MVP2 | [#208](https://github.com/shripathiraman/datamappinggen/issues/208) | Closed |
| US-2006 Layout tests at three screen sizes | E20 Works on any screen | P0 | MVP2 | [#209](https://github.com/shripathiraman/datamappinggen/issues/209) | Closed |
| US-2101 Questions are their own records | E21 Open questions redesign | P0 | MVP2 | [#211](https://github.com/shripathiraman/datamappinggen/issues/211) | Closed |
| US-2102 Ask about a row, hop, flow, field or dataset | E21 Open questions redesign | P1 | MVP2 | [#212](https://github.com/shripathiraman/datamappinggen/issues/212) | Closed |
| US-2103 Owner and due date | E21 Open questions redesign | P1 | MVP2 | [#213](https://github.com/shripathiraman/datamappinggen/issues/213) | Closed |
| US-2104 Open questions block completion | E21 Open questions redesign | P0 | MVP2 | [#214](https://github.com/shripathiraman/datamappinggen/issues/214) | Closed |
| US-2105 Questions page | E21 Open questions redesign | P0 | MVP2 | [#215](https://github.com/shripathiraman/datamappinggen/issues/215) | Closed |
| US-2106 Update Excel/CSV import for question records | E21 Open questions redesign | P1 | MVP2 | [#242](https://github.com/shripathiraman/datamappinggen/issues/242) | Closed |
| US-2107 Update Impact Report, sample data and flow cloning for question records | E21 Open questions redesign | P1 | MVP2 | [#243](https://github.com/shripathiraman/datamappinggen/issues/243) | Closed |
| US-2108 Remove legacy mapping.open_question flag and write path | E21 Open questions redesign | P1 | MVP2 | [#244](https://github.com/shripathiraman/datamappinggen/issues/244) | Closed |
| US-2201 Mark sensitive (PII) fields | E22 Capture and lineage gaps | P1 | MVP2 | [#227](https://github.com/shripathiraman/datamappinggen/issues/227) | Closed |
| US-2202 Allowed values on a field | E22 Capture and lineage gaps | P2 | MVP2 | [#228](https://github.com/shripathiraman/datamappinggen/issues/228) | Closed |
| US-2203 Filter and join note on every hop | E22 Capture and lineage gaps | P1 | MVP2 | [#229](https://github.com/shripathiraman/datamappinggen/issues/229) | Closed |
| US-2204 Source fields not used in a hop | E22 Capture and lineage gaps | P1 | MVP2 | [#230](https://github.com/shripathiraman/datamappinggen/issues/230) | Closed |
| US-2205 Search inside mapping rules, notes and open questions | E22 Capture and lineage gaps | P1 | MVP2 | [#231](https://github.com/shripathiraman/datamappinggen/issues/231) | Closed |
| US-2206 Lineage Excel download and end-to-end flow view | E22 Capture and lineage gaps | P1 | MVP2 | [#232](https://github.com/shripathiraman/datamappinggen/issues/232) | Closed |
| US-2207 Business name on a field | E22 Capture and lineage gaps | P2 | MVP2 | [#239](https://github.com/shripathiraman/datamappinggen/issues/239) | Closed |
| US-2208 Connect two datasets from the lineage page | E22 Capture and lineage gaps | P2 | MVP2 | [#283](https://github.com/shripathiraman/datamappinggen/issues/283) | Closed |
| US-2301 Lineage for a whole dataset | E23 Lineage diagram | P0 | MVP2 | [#271](https://github.com/shripathiraman/datamappinggen/issues/271) | Closed |
| US-2302 Diagram view with dataset cards | E23 Lineage diagram | P0 | MVP2 | [#272](https://github.com/shripathiraman/datamappinggen/issues/272) | Closed |
| US-2303 Column-to-column lines and path highlight | E23 Lineage diagram | P0 | MVP2 | [#273](https://github.com/shripathiraman/datamappinggen/issues/273) | Closed |
| US-2304 See the rule behind a line | E23 Lineage diagram | P0 | MVP2 | [#274](https://github.com/shripathiraman/datamappinggen/issues/274) | Closed |
| US-2305 Zoom, mini-map and column search | E23 Lineage diagram | P1 | MVP2 | [#275](https://github.com/shripathiraman/datamappinggen/issues/275) | Closed |
| US-2306 Usable on big lineages, by keyboard and on a tablet | E23 Lineage diagram | P1 | MVP2 | [#276](https://github.com/shripathiraman/datamappinggen/issues/276) | Closed |
| US-2307 Lineage page for all flows, a project or a flow | E23 Lineage diagram | P0 | MVP2 | [#278](https://github.com/shripathiraman/datamappinggen/issues/278) | Closed |
| US-2308 Sensitive path, hop labels and layers | E23 Lineage diagram | P1 | MVP2 | [#279](https://github.com/shripathiraman/datamappinggen/issues/279) | Closed |
| US-2309 Side panel for datasets, hops and column traces | E23 Lineage diagram | P1 | MVP2 | [#280](https://github.com/shripathiraman/datamappinggen/issues/280) | Closed |
| US-2310 Depth limit and Focus here | E23 Lineage diagram | P1 | MVP2 | [#281](https://github.com/shripathiraman/datamappinggen/issues/281) | Closed |
| US-2311 Move cards and reset the layout | E23 Lineage diagram | P2 | MVP2 | [#282](https://github.com/shripathiraman/datamappinggen/issues/282) | Closed |
| US-2312 Full screen lineage diagram | E23 Lineage diagram | P1 | MVP2 | [#302](https://github.com/shripathiraman/datamappinggen/issues/302) | Closed |
| US-2313 Overview panel that folds away | E23 Lineage diagram | P1 | MVP2 | [#303](https://github.com/shripathiraman/datamappinggen/issues/303) | Closed |

**Totals:** 23 epics (E1–E23). Re-planned 2026-12-19: E16 (rest), E17 and E18 are in the Later milestone; E20 (6 stories, all done) and E21 (5 stories) added. Scope check 2026-12-19: E22 (7 stories, incl. US-2207 business name) and US-1504 added. Updated 2026-12-20: E21 expanded to 8 stories (`US-2106` import, `US-2107` impact/sample/clone, `US-2108` Option B legacy flag removal); `US-1504` and `US-2201` synced as Closed. Updated 2026-12-22: E23 Lineage diagram added with 6 stories, then extended to 11 from Shripathi's prototype, and `US-2208` added to E22; other rows were not re-synced.

## Bug issues

| Issue | Title | Epic | Priority | Milestone | Status |
|---|---|---|---|---|---|
| [#70](https://github.com/shripathiraman/datamappinggen/issues/70) | Deleting a system answers 500 if a dataset is added at the same moment | E2 | - | MVP1 | Closed |
| [#71](https://github.com/shripathiraman/datamappinggen/issues/71) | Long field path in a non-Latin script answers 500 | E2 | - | MVP1 | Closed |
| [#87](https://github.com/shripathiraman/datamappinggen/issues/87) | BUG-1 Cloning a flow answers 500 if a mapped field is deleted at the same moment | E4 | - | MVP1 | Closed |
| [#88](https://github.com/shripathiraman/datamappinggen/issues/88) | BUG-2 Decimal with scale 0 to integer wrongly warns "the fraction is lost" | E4 | - | MVP1 | Closed |
| [#89](https://github.com/shripathiraman/datamappinggen/issues/89) | BUG-3 Float to bounded decimal never shows a warning | E4 | - | MVP1 | Closed |
| [#90](https://github.com/shripathiraman/datamappinggen/issues/90) | BUG-4 API refuses multiple sources on not-needed rows | E4 | - | MVP1 | Closed |
| [#91](https://github.com/shripathiraman/datamappinggen/issues/91) | BUG-5 Clone flow disabled when project list fails | E4 | - | MVP1 | Closed |
| [#158](https://github.com/shripathiraman/datamappinggen/issues/158) | BUG-209 Catalogue tree view guide lines are gapped and misaligned with parent chevrons | E2 | - | MVP1 | Closed |
| [#162](https://github.com/shripathiraman/datamappinggen/issues/162) | [BUG-210] - Catalogue - Critical functional & trust bugs: misleading counts, contradictory filters, missing CSS, broken back-nav, stale search | E2 | P0 | MVP1 | Closed |
| [#163](https://github.com/shripathiraman/datamappinggen/issues/163) | [BUG-212] - Catalogue -  Visual hierarchy, IA & polish: header/search chrome, tier differentiation, loading skeletons, list styling, keyboard nav | E2 | P2 | MVP1 | Closed |
| [#164](https://github.com/shripathiraman/datamappinggen/issues/164) | [BUG-211] - Catalogue - High-impact layout & workflow issues: cramped split-pane, inspector overflow, repetitive usage cards, tree sync, list pagination | E2 | P1 | MVP1 | Closed |
| [#172](https://github.com/shripathiraman/datamappinggen/issues/172) | [BUG-213] - Catalogue - Stale tree cache when inspecting from List view & minor list/touch-target polish | E2 | P1 | MVP2 | Closed |
| [#185](https://github.com/shripathiraman/datamappinggen/issues/185) | [BUG-214] - Impact - High-impact functional & trust bugs: .hop CSS collision, picker hides flows/drops fields, missing subject header, hidden notes/open questions | E7 | P0 | MVP2 | Closed |
| [#187](https://github.com/shripathiraman/datamappinggen/issues/187) | [BUG-215] - Impact - Medium-impact layout & workflow issues: flow impact semantics, collapsible picker, report filtering & duplicate-side count, redundant full-report link & breadcrumb | E7 | P1 | MVP2 | Closed |
| [#186](https://github.com/shripathiraman/datamappinggen/issues/186) | [BUG-216] - Impact - Minor polish & visual details: arrow spacing/wrapping, tabular-nums & loading skeleton, directional Source/Target badges | E7 | P2 | MVP2 | Closed |
| [#222](https://github.com/shripathiraman/datamappinggen/issues/222) | BUG-217: Dataset detail shows Import schema (API modal) for non-API kinds | E15 | P1 | MVP2 | Closed |
| [#223](https://github.com/shripathiraman/datamappinggen/issues/223) | BUG-218: Global search bar is right-aligned instead of centered | E15 | P2 | MVP2 | Closed |
| [#252](https://github.com/shripathiraman/datamappinggen/issues/252) | BUG-222: Redesign Questions page as table + drawer and tab the Mapping panel | E21 | P1 | MVP2 | Closed |
| [#254](https://github.com/shripathiraman/datamappinggen/issues/254) | BUG-223: Add standard record pagination to Questions detail drawer | E21 | P2 | MVP2 | Closed |
| [#256](https://github.com/shripathiraman/datamappinggen/issues/256) | BUG-224: Only highlight one row at a time in Mapping grid | E21 | P2 | MVP2 | Closed |
| [#259](https://github.com/shripathiraman/datamappinggen/issues/259) | BUG-225: Use standard right-side detail drawer with pagination on Mapping page | E21 | P1 | MVP2 | Open |
| [#322](https://github.com/shripathiraman/datamappinggen/issues/322) | BUG-231: Viewers see edit-only menus, and the sidebar user box is misaligned | E12 | P1 | MVP3 | Open |
| [#324](https://github.com/shripathiraman/datamappinggen/issues/324) | BUG-232: A Viewer account can be made Editor or Owner of a project | E9 | P1 | MVP3 | Open |
| [#328](https://github.com/shripathiraman/datamappinggen/issues/328) | BUG-233: Some changes are saved without a Save click or a confirmation | E9 | P1 | MVP3 | Open |
| [#329](https://github.com/shripathiraman/datamappinggen/issues/329) | BUG-234: Five bugs found by testing as Editor and Viewer | E9 | P1 | MVP3 | Open |
| [#330](https://github.com/shripathiraman/datamappinggen/issues/330) | UX: Clearer screens for Editors and Viewers | E9 | P2 | MVP3 | Open |
