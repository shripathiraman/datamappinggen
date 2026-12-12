# GitHub issue plan (for approval)

Nothing below exists on GitHub yet. Issues are created only after Shripathi approves this plan.

## Structure

- **Milestones:** `MVP1`, `MVP2`, `Later`.
- **Epic issues:** one per epic (E1–E11), label `type:epic`. Each story is attached as a GitHub **sub-issue** of its epic, so the epic shows a progress bar.
- **Story issues:** one per user story, label `type:story`, plus `epic:E<n>` and `priority:P0|P1|P2`. Title = `US-xxx <story name>`. Body = story statement, acceptance criteria as a checklist, test type, links to PRD and relevant ADR.
- **Labels:** `type:epic`, `type:story`, `epic:E1` … `epic:E11`, `priority:P0`, `priority:P1`, `priority:P2`, `needs-decision` (for E10, not yet confirmed).
- **Definition of done** (in every story): AC automated as pytest/httpx or Playwright tests, CI green, PR links the issue with `Closes #n`.
- **Not included:** a GitHub Projects board. It can only be created through GitHub's GraphQL API, which this environment cannot use. You can add one in the GitHub UI in a minute and filter by milestone.

## Epics

| Epic | Name | Milestone | Stories |
|---|---|---|---|
| E1 | Foundation & access | MVP1 | 6 |
| E2 | System & dataset catalogue | MVP1 | 6 |
| E3 | Projects & flows | MVP1 | 5 |
| E4 | Field mapping & transformations | MVP1 | 6 |
| E5 | Bulk import from Excel/CSV | MVP1 | 4 |
| E6 | Schema auto-discovery | MVP1 | 5 |
| E7 | Search, lineage & impact | MVP1 | 3 |
| E8 | Excel export | MVP1 | 3 |
| E9 | Shared deployment & SSO | MVP2 | 4 |
| E10 | Change control (to be confirmed, `needs-decision`) | MVP2 | 2 |
| E11 | AI assist | Later | 0 |

## Story issues

| Issue title | Epic | Priority | Milestone |
|---|---|---|---|
| US-101 Run the app with one command | E1 Foundation & access | P0 | MVP1 |
| US-102 Sign in and out | E1 Foundation & access | P0 | MVP1 |
| US-103 Manage users | E1 Foundation & access | P0 | MVP1 |
| US-104 Audit stamps on every record | E1 Foundation & access | P1 | MVP1 |
| US-105 CI pipeline | E1 Foundation & access | P0 | MVP1 |
| US-106 Load sample data | E1 Foundation & access | P2 | MVP1 |
| US-201 Manage systems | E2 System & dataset catalogue | P0 | MVP1 |
| US-202 Manage datasets | E2 System & dataset catalogue | P0 | MVP1 |
| US-203 Manage fields | E2 System & dataset catalogue | P0 | MVP1 |
| US-204 Nested JSON fields | E2 System & dataset catalogue | P0 | MVP1 |
| US-205 See where a field is used | E2 System & dataset catalogue | P0 | MVP1 |
| US-206 Browse and filter the catalogue | E2 System & dataset catalogue | P1 | MVP1 |
| US-301 Manage projects | E3 Projects & flows | P0 | MVP1 |
| US-302 Create a flow from a scenario template | E3 Projects & flows | P0 | MVP1 |
| US-303 Manage nodes in a flow | E3 Projects & flows | P0 | MVP1 |
| US-304 Flow diagram | E3 Projects & flows | P1 | MVP1 |
| US-305 Clone a flow | E3 Projects & flows | P2 | MVP1 |
| US-401 Map fields between adjacent nodes | E4 Field mapping & transformations | P0 | MVP1 |
| US-402 Transformation type and rule | E4 Field mapping & transformations | P0 | MVP1 |
| US-403 Completeness and "not needed" | E4 Field mapping & transformations | P0 | MVP1 |
| US-404 Type and length mismatch warnings | E4 Field mapping & transformations | P1 | MVP1 |
| US-405 Notes and open questions on mappings | E4 Field mapping & transformations | P1 | MVP1 |
| US-406 Suggest mappings by name | E4 Field mapping & transformations | P2 | MVP1 |
| US-501 Download import templates | E5 Bulk import from Excel/CSV | P0 | MVP1 |
| US-502 Import catalogue fields | E5 Bulk import from Excel/CSV | P0 | MVP1 |
| US-503 Import mappings | E5 Bulk import from Excel/CSV | P0 | MVP1 |
| US-504 Import error report | E5 Bulk import from Excel/CSV | P1 | MVP1 |
| US-601 Save a database connection securely | E6 Schema auto-discovery | P0 | MVP1 |
| US-602 Discover tables and columns (Postgres) | E6 Schema auto-discovery | P0 | MVP1 |
| US-603 Support SQL Server, Oracle and MySQL | E6 Schema auto-discovery | P1 | MVP1 |
| US-604 Re-discover and show drift | E6 Schema auto-discovery | P1 | MVP1 |
| US-605 Test connection and read-only advice | E6 Schema auto-discovery | P1 | MVP1 |
| US-701 Global search | E7 Search, lineage & impact | P0 | MVP1 |
| US-702 Field lineage | E7 Search, lineage & impact | P0 | MVP1 |
| US-703 Impact report | E7 Search, lineage & impact | P0 | MVP1 |
| US-801 Export a flow | E8 Excel export | P0 | MVP1 |
| US-802 Export a dataset | E8 Excel export | P1 | MVP1 |
| US-803 Export a whole project | E8 Excel export | P1 | MVP1 |
| US-901 Deploy on a shared server | E9 Shared deployment & SSO | P0 | MVP2 |
| US-902 Single sign-on (OIDC) | E9 Shared deployment & SSO | P0 | MVP2 |
| US-903 Project-level roles | E9 Shared deployment & SSO | P1 | MVP2 |
| US-904 Import laptop data into the shared server | E9 Shared deployment & SSO | P1 | MVP2 |
| US-1001 Mapping history | E10 Change control | P1 | MVP2 |
| US-1002 Review and sign-off | E10 Change control | P2 | MVP2 |

**Totals:** 11 epic issues, 44 story issues (38 MVP1, 6 MVP2) = 55 issues.
