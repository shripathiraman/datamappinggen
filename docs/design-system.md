# UI design system (MVP1)

Generated with the **ui-ux-pro-max** skill (`--design-system`, query "B2B data governance productivity tool") and reviewed with Anthropic's **frontend-design** skill. Tokens live in `frontend/src/styles/tokens.css`.

## Direction

A working tool for BAs and engineers who today live in Excel and SQL clients: ink on paper, dense but calm, one signal colour. The one expressive element is the login page's mapping sketch (screen → API → table) whose wires draw in once; everything else stays quiet.

Changes from the skill's raw output and why:

- Kept its flat style, light mode and teal focus colour; darkened teal to `#0F766E` so white text passes 4.5:1.
- Replaced its orange CTA with teal for actions and kept amber for warnings only, so colour means one thing.
- Swapped Plus Jakarta Sans for **IBM Plex Sans** (engineering/data heritage, excellent tabular figures) and **IBM Plex Mono** used only for identifiers (field paths, usernames), where monospace carries meaning.
- Fonts are self-hosted (`@fontsource`), so the app works offline on a laptop and the CSP can stay `font-src 'self'`.

## Palette

Semantic tokens (US-1202). Components use only these; `app.css` has no hex values. Ratios are WCAG contrast against `--surface` unless noted, and are re-checked in both themes by `e2e/theme.spec.ts` (axe for text, a token check for non-text 3:1).

| Token | Light | Dark | Use |
| ------- | ------- | ------ | ----- |
| `--bg` | #F6F7F9 | #0E131B | App background |
| `--surface` | #FFFFFF | #161D28 | Tables, dialogs, menus |
| `--surface-2` | #FAFBFC | #1B2330 | Table header |
| `--text` | #172033 (16.3:1) | #E6EAF0 (14.0:1) | Body text |
| `--text-2` | #4A5568 (7.5:1) | #A9B3C2 (8.0:1) | Secondary text |
| `--border` | #D5DAE2 | #2A3342 | Decorative dividers |
| `--border-strong` | #808A99 (3.3:1 on bg) | #6B7687 (3.7:1) | Input and button borders (non-text 3:1) |
| `--accent` | #0F766E (5.5:1) | #2DD4BF (9.1:1) | Primary action, links, selected |
| `--accent-strong` | #0B5A54 | #5EEAD4 | Hover, accent text on `--accent-wash` |
| `--on-accent` | #FFFFFF | #04201D | Text on `--accent` (5.5:1 / 9.2:1) |
| `--focus` | #0F766E | #2DD4BF | Focus ring (rail and login story use `--wire`, since teal is under 3:1 on the light theme's dark rail) |
| `--warn` | #A14D07 | #F4A95C | Warnings, editor badge |
| `--danger` | #B42318 | #F97066 | Destructive actions, errors |
| `--danger-text` | #7A1A12 | #FFB4AB | Error text on `--danger-wash` |
| `--rail-bg` | #172033 | #090D13 | Nav rail, login story, tooltips (dark panel in both themes; dark adds a `--rail-border`) |
| `--wire` | #5EEAD4 | #5EEAD4 | Mapping wires and marks on the rail |

## Rules

- WCAG 2.1 AA: 4.5:1 text contrast, visible 3px focus ring, 44px minimum targets, labels on every input, `prefers-reduced-motion` respected.
- Role and status badges always carry a text label; colour only reinforces it.
- Native `<dialog>` for modals and right-side detail drawers (focus trap, `inert` background, and `Escape` for free; see US-1203).
- Hide what a role can't do (`CanWrite`), and the API enforces it anyway.
- Every page names the browser tab with `usePageTitle`.
- What lies over the page without being a dialog (the row panel) closes with Escape from anywhere.
- Nothing is saved before a Save click (BUG-233), except a mapping row, whose panel says what is saved. A save that fails keeps what was entered (BUG-234). Mark a form that tracks its own changes with `data-dirty`, so that drawers ask before they drop them. One Save button per form or tab, never one per row (`useRolePicks`).
- The button that submits a form is green (`btn--primary`), whether it says Save, Add or Share. Other buttons are `btn--secondary`. Of the buttons in a page's header, only the main one is green.
- Things are added and edited in the right detail drawer, not in a form on the page. The "Add" and "New" buttons of a page are together in its header; a table row has an "Edit" or "Manage" button, and removing or deleting is inside that drawer.
- Controls in a list line up in columns, whatever the length of the names.
- Buttons have text. There is no icon-only delete button.
- What takes effect at once and takes something away, or gives access, asks first with `ConfirmButton`.
- An on/off filter in a filter bar is a `.filter-switch`: a checkbox drawn as a switch, in a box as tall as the selects.
- Copy: sentence case, verbs on buttons ("Add user", "Deactivate user"), errors say what to do next.

## Sidebar (US-1201)

- Expanded rail is 248px. Collapsed rail is 64px and icon-only; the brand shows the mark only and the user block shows only the avatar button that opens the user menu.
- The collapse toggle is a `<button>` with `aria-expanded` and `aria-controls` pointing at the rail, labelled "Collapse sidebar" / "Expand sidebar", and at least 44px.
- Collapsed nav links keep their text as the accessible name (visually hidden) and show it as a tooltip on hover and keyboard focus. Escape hides it.
- The state is stored in `localStorage` per browser, not on the user account.
- Below 900px the rail is already a top bar, so the toggle is hidden there.
- The bottom of the rail is a **user menu** button (name, username, role). It opens a menu with the Theme choice and Sign out, so later preferences have one home instead of more rail buttons. In the collapsed rail the button shows an avatar icon only.
- Its icon and text start where the menu's do. A long name or username is cut with "…"; the role badge stays whole.
- Viewers don't get Projects, Systems and Import in the menu (BUG-231). The pages still open from Workspace and links, and the API decides what they may do.
- Width change animates only when `prefers-reduced-motion` allows it.

## Themes (US-1202)

- Built in US-1202. The user menu is a disclosure button (`aria-expanded`) opening a panel with a native radio group, not an ARIA `menu`: native radios announce the current choice and give arrow-key selection for free. Escape, a click outside or tabbing out closes it; Escape returns focus to the button.
- Three choices: **Light**, **Dark** and **System** (default, follows `prefers-color-scheme`). Shown as a labelled radio group in the user menu, never as a single cycling icon, so the current state is always visible.
- Components use **semantic tokens** only (for example `--bg`, `--surface`, `--text`, `--text-2`, `--border`, `--rail-bg`, `--rail-text`, `--accent`, `--focus`). No hex values in `app.css`. The rail and login story use their own `--rail-bg` token (they used `--ink` before US-1202).
- Dark values are set under `[data-theme="dark"]` on `<html>`, and `color-scheme` is set to match so native inputs and scrollbars follow.
- Every text pair meets 4.5:1 and non-text UI 3:1 in both themes; the dark hex values are added to the palette table in the build PR after contrast checks. Teal and amber are re-tuned for dark backgrounds rather than reused.
- The choice is stored in `localStorage` per browser and applied before first paint by a small static script (`frontend/public/theme-init.js`, logic mirrored in `src/theme.ts`; key `dmg.theme`, absent = System) (the CSP allows no inline script), so there is no flash of the wrong theme, including on the login page.

## Catalogue Tree & Side Inspector (US-207)

- Master-detail explorer: `role="tree"` hierarchy (`System → Dataset → Field → Nested fields`) with continuous full-height `1px solid var(--border)` vertical indentation guides aligned under each parent chevron (leaf fields omit dot icons), `Tree | List` segmented toggle, and a `360px` sticky Side Inspector (`--accent-wash` row selection).
- Uses semantic tokens only (no hex values in CSS) with `150ms` transitions respecting `prefers-reduced-motion`.
- Filter controls wrap cleanly on narrow viewports, and the Side Inspector stacks below the tree below `1120px` so row metadata stays legible without horizontal overflow.

## Right-Side Detail Drawer (US-1203)

- **Hybrid surface split**: Standard CRUD, inspection, flow node, and table discovery overlays use a right-docked slide-over `<dialog>` drawer (`100dvh`, sticky `.dialog__head` + scrollable `.dialog__body`); wide multi-column import previews (`Import API schema`, `Import mappings`, `960px`) and single-field prompts (`Test connection` password, `520px`) remain centered modals. `CatalogueSideInspector` (`/catalogue`, `US-207`) stays an inline split pane.
- **Width tiers**: `520px` for standard create/edit forms, `640px` for multi-tab Field inspection and Discover tables, collapsing to `100vw` below `640px`.
- **Tokens & motion**: `--surface` panel with `1px solid var(--border)` left hairline, `--shadow`, `--backdrop` scrim, and `--accent-wash` (`is-selected`) active table row highlight. `200ms` `translateX(100%) → translateX(0)` slide-in using `--ease`, disabled under `prefers-reduced-motion`. Locks background page scroll while open so only the drawer body scrolls.
- **Unsaved-changes guard**: Automatic `<form>` snapshot comparison intercepts backdrop click, `Escape` (`onCancel`), `×`, and header pagination when dirty, showing an inline `role="alert"` bar under the sticky header (`Keep editing` auto-focused, `Discard changes` / `Discard & continue`).
- **Header record pagination**: Existing-record table drawers (Systems, Datasets, Fields, Connections, Projects, Users) show `‹` / `›` buttons and a `tabular-nums` counter (e.g. `1 / 12`) beside `×`, stepping through visible table order and scrolling the active row into view.

## MVP2 Complex Mapping & Rules Library UI Patterns

Aligned with the **Impeccable** (Operate mode, quality floor, non-blocking warnings) and **UI UX Pro Max** (high-density B2B data tables, keyboard-first focus management) guidelines:

- **Consistent 3-Zone Navigation:**
  - Add **Rules** (`Rules Library`) to the primary left rail (`AppShell`) using the existing icon + tooltip pattern (`US-1201`) so BAs and Tech Leads reach centralized rules and lookups in one click.
  - Keep context via top breadcrumbs (`Projects › <Project> › <Flow> › <Hop>`) and never stack modal dialogs on top of drawers.
- **Flow Diagram (`NodeChain`) Branching & Step Badges:**
  - Render `N:1` (converging sources) and `1:N` (diverging targets) left-to-right with clean orthogonal/curved wires using `--border-strong` (inactive) and `--accent` (selected branch).
  - *(US-1601, 2026-12-18)* Branching flows use the `.flow-canvas`: node cards (`.flow-card`, dataset name first, system below) placed in columns by depth, wires in an `aria-hidden` SVG layer, and one `.hop--chip` per wire at its midpoint that opens the hop's grid. Wires that skip a column bend below the cards, each a step deeper. Writers drag from a card's `44px` `.flow-card__handle` onto another card (dashed `--accent` ghost wire; drop targets dashed `--accent`, the hovered one `--accent-wash`, invalid ones dimmed with their reason); a click or Enter on the handle opens the **Connections** dialog's "Sends data to" checklist (`.connect-list`), the keyboard path. Unconnected nodes sit in a dashed `--warn` "Not connected" tray with an `.alert--warn` naming them.
  - Display compact, pill-shaped **Hop Transform Step** badges (`Join`, `Filter`, `Aggregate`, `Split`) directly on the hop connector; clicking a badge opens the **Transform Step Drawer** in place.
- **Right Slide-Over Inspector (`Rule & Lineage Inspector` / `Transform Step Drawer`):**
  - Width: `420px`–`480px` on desktop (`>= 1024px`), full-width sheet below `900px`.
  - Uses `--surface` background, `1px solid --border` left divider, sticky header with close button (`Escape` closes and returns focus to the triggering grid cell/badge per React focus best practices), and tabbed sections (`Rule`, `Lineage`, `Used In`).
- **Grid Cell Density & Version Badges:**
  - Mapping grid rows stay single-line height by default: reusable rules render as a single chip (`<Rule Name> · v1`), and available updates render as a non-blocking `--warn` badge (`v2 available`) that opens a side-by-side diff inside the inspector rather than blocking edits.
  - All new interactive controls meet WCAG 2.1 AA (`4.5:1` text contrast, `3:1` non-text border/focus contrast, `44px` minimum target height) and are verified in Light and Dark themes via `e2e/theme.spec.ts`.

## Modal & Import Rules (E18)

- **Wide centered `<Dialog>` modals on `/import`**: File and schema imports (`Import catalogue fields`, `Import mappings`, `Import API schema`) open inside centered wide (`960px`) `<Dialog>` modals triggered from each template section's `.import-template__head .actions` bar (`Excel template`, `CSV template`, and rightmost `Import` `btn--primary`).
- **Ephemeral controls & active-import guards**: Apply `data-no-dirty` to non-persisted file pickers, profile/sheet/header selectors, preview filters, and import option checkboxes so closing an idle modal never triggers false `"You have unsaved changes"` discard prompts. While an import commit is in flight (`busy === "import"`), block accidental backdrop/Escape dismissal.
- **Preview bar, status filters & table polish**: Keep `Import N rows` (`btn--primary`) in a sticky top action bar above the preview table alongside clickable status filter tabs (`All`, `New`, `Update`, `Unchanged`, `Skipped`, `Errors`). Use `.table__num` (`tabular-nums`) on preview row indices and render `—` for empty optional examples instead of `None`.

## Impact Report & Picker Rules (E7)

- **Scoped Hop cells (no `.hop` collision)**: `ImpactReport` table cells must use a dedicated inline class (e.g. `.impact-hop`) rather than `.hop` (which styles Flow editor interactive dashed hop buttons), so source `→` target node pairs render inline without dashed borders or pointer cursors.
- **Impact picker (`/impact`)**:
  - Label the target search `"Find an impact target"` so it is clearly distinct from workspace-wide search.
  - When **Show** is `"Datasets, Fields & Flows"` and the query is empty, return a balanced mix of datasets, fields, and flows rather than only datasets.
  - Search results must not starve flows behind 12 dataset/field hits; display a `"Showing top N"` truncation hint when capped and a loading indicator during debounce/fetch.
  - Once a target is selected, collapse the picker into a compact summary bar with an actionable subject link (`Open dataset` / `Open field` / `Open flow`) and a `"Change target"` toggle so the report stays above the fold.
- **Report header, semantics & navigation ([#196](https://github.com/shripathiraman/datamappinggen/issues/196))**:
  - Apply `.page--wide` (`1440px`) to `ImpactPage` and `ImpactReportPage`, keeping `.table-wrap` horizontal scrolling on narrower viewports.
  - Always display the selected subject (entity kind badge + full name/path + detail link) in the `ImpactReport` header regardless of picker filter state or direct deep-links (`/impact?kind=...&id=...`).
  - Explain Flow impact semantics (only *external* mappings touching the flow's datasets are listed) on `/impact` as well as `ImpactReportPage`.
  - Make **Project**, **Flow**, **Hop**, and **Field** (`dataset_id` on `ImpactRow` opening `/datasets/:datasetId?field=:fieldId`) navigable in report rows using subtle link styling, keeping `Open mapping` as the clearest primary row action.
  - Pass a validated internal `?from=` return URL on Impact navigation links so destination pages (`FlowPage`, `ProjectDetailPage`, `DatasetDetailPage`) render `← Back to impact results` and preserve it across project/flow transitions, hop switches, and closing a field drawer.
  - Hide `Open full report` on `/impact` (where the full report is already inline); keep it in `DatasetDetailPage`'s field drawer and carry active filters to the dedicated report route.
  - On `ImpactReportPage`, include a contextual link back to `/impact` (preserving active filters) and render Flow breadcrumbs as `Projects › <Project Name> › <Flow Name>`.
- **Table density, filters & visual polish**:
  - List the whole downstream path, nearest step first, with a **Step** column (`Step 1` uses the field itself; not "Direct", which is a transform type), and always show "Covers only projects you can access." under the counts, also when there are no rows.
  - Surface `open_question` and `note` from `ImpactRow` directly in the web table so unresolved caveats are visible without exporting `.xlsx`.
  - Provide quick filters for **Side** (`Reads from` / `Writes to`, matching row badges), **Project / Flow**, **Transform type**, and **Open questions only**, synced to URL search params (`side`, `flow`, `transform`, `open`) merged without overwriting `?field=` on `DatasetDetailPage`. Clarify when unique mapping count differs from table row count (same mapping touching both sides).
  - Use directional side badges (`Reads from` / `Writes to`), `.num` (`tabular-nums`) on summary counts, a stable loading skeleton (avoiding bare `<h1>` layout jumps), and an `inline-flex` gap + `overflow-wrap: anywhere` around `source → target` paths in the Mapping column.

## Lineage diagram (E23)

- **Look:** reuse the tokens and card style of the flow diagram (`.flow-card`), so the two diagrams look alike in light and dark themes. The screen is reused from the prototype (ADR-0009).
- **Card:** dataset name first, system and kind below, then the column rows. On the all-flows page cards start closed: lines join the headers until a card is opened. The starting dataset has a **Start** badge. Unmapped columns shown by **Show all columns** are muted.
- **Lines:** `--border-strong` by default, `--accent` on the highlighted path, everything else dimmed. Hops of flows outside the current scope are dashed. Cycles are dotted and labelled **Cycle**. The sensitive path uses the error red together with the word **Sensitive** on the line and the badge on the column. A line back to the left leaves its card on the left. State never rests on colour alone.
- **Toolbar:** one bordered row above the diagram: Scope, Depth, the search, **Columns** and **Layers**. It wraps on a tablet. The Table view keeps only Scope and Depth. **Columns** opens or closes all cards, and is lit while any card shows its columns; the same switch is the first box in **Layers**. **Layers** drops down over the diagram and closes with Escape or a click elsewhere.
- **Hop labels:** each hop names its flow and its progress (`7/7`) at header height, and keeps that label when its columns are open.
- **Zoom:** the diagram opens fitted, but never below 80%: from there text can be read and buttons are at least 24 px high. If it doesn't fit, it opens on the highlighted column or the starting card, or at the top left. Zoom out, the percentage, zoom in, **Fit to screen** and **Reset layout** float at the bottom left of the diagram, and the mini-map, which takes no clicks, at the bottom right. The wheel zooms only with Ctrl or Cmd. A column that was searched for is shown at 80% or larger.
- **Full screen:** the zoom bar opens the diagram as a modal with a 16 px margin over the dimmed page. It is the same diagram, so nothing resets. Escape clears what is selected first and closes last.
- **Keyboard:** every line and hop is a button with its two ends as its name. While a path is highlighted, the Tab key stops only at the lines on it. The focus ring keeps its thickness when the diagram is zoomed out.
- **Side panel:** in one frame with the diagram, on its right and equally high, with its own scroll bar. It is always showing something: the overview, or the selected dataset, hop, line or column. At 1120 px and below it sits under the diagram, so it never hides the path it explains. Picking something moves the focus to the panel's heading; **Close** or Escape gives it back. The overview can be folded away: it starts open above 1120 px and folded below. A selection always shows, and the panel folds again when it is cleared.
- **Move cards:** drag the header, or Shift and an arrow key on the name. Kept per scope in `localStorage`; Reset layout clears it. Other cards never move along.
- **Connect datasets:** a button in the page head, for editors, opens a drawer. Suggested columns start unticked, and the button says how many will be mapped. It makes a new flow; the diagram itself never changes data.
- **Page:** `.page--wide`. The diagram pans inside its own box and never makes the page scroll sideways at 768 px or wider.

## Workspace Command Center (`/`, E19 / US-1901)

- **Role- & state-aware landing layout**: Replace static placeholder text on `/` (`HomePage.tsx`) with a live command center: greeting (`Welcome, {display_name || username}`), role-tailored quick actions (`editor`/`admin` vs. `viewer`), clickable 4-card KPI strip (`.kpi-grid` with `.num` tabular figures), **Continue working** recent flows table (`.table__num`), **Attention needed** queue (open questions, `missing_in_source` schema drift), and interactive 5-scenario template cards.
- **Scenario grid borders**: `.scenarios ul` uses a clean responsive CSS grid with uniform `1px solid var(--border)` card borders (no overlapping double bottom borders or missing column dividers).
- **Admin Sample Data utility**: Controlled by `DMG_ENABLE_SAMPLE_DATA` (default `true`), tracks `blueharbor_loaded` and `self_sample_loaded` independently, uses `.alert--ok` / `.alert--error` feedback, requires a confirmation `<Dialog>` before `Remove sample data`, and collapses into a bottom utility `<details>` footer once `>= 1` non-sample project exists.
