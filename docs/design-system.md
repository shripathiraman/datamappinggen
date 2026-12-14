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
| Token | Hex | Use |
|-------|-----|-----|
| `--ink` | #172033 | Text, nav rail (light theme) |
| `--paper` | #F6F7F9 | App background |
| `--surface` | #FFFFFF | Tables, dialogs |
| `--signal` | #0F766E | Primary action, focus ring, active nav |
| `--wire` | #5EEAD4 | Mapping wires on dark |
| `--amber` | #A14D07 | Warnings, editor badge |
| `--danger` | #B42318 | Destructive actions, errors |

## Rules
- WCAG 2.1 AA: 4.5:1 text contrast, visible 3px focus ring, 44px minimum targets, labels on every input, `prefers-reduced-motion` respected.
- Role and status badges always carry a text label; colour only reinforces it.
- Native `<dialog>` for modals (focus trap and Escape for free).
- Hide what a role can't do (`CanWrite`), and the API enforces it anyway.
- Copy: sentence case, verbs on buttons ("Add user", "Deactivate user"), errors say what to do next.

## Sidebar (US-1201)
- Expanded rail is 248px. Collapsed rail is 64px and icon-only; the brand shows the mark only and the user block shows only the sign-out button.
- The collapse toggle is a `<button>` with `aria-expanded` and `aria-controls` pointing at the rail, labelled "Collapse sidebar" / "Expand sidebar", and at least 44px.
- Collapsed nav links keep their text as the accessible name (visually hidden) and show it as a tooltip on hover and keyboard focus.
- The state is stored in `localStorage` per browser, not on the user account.
- Below 900px the rail is already a top bar, so the toggle is hidden there.
- The bottom of the rail is a **user menu** button (name, username, role). It opens a menu with the Theme choice and Sign out, so later preferences have one home instead of more rail buttons. In the collapsed rail the button shows an avatar icon only.
- Width change animates only when `prefers-reduced-motion` allows it.

## Themes (US-1202)
- Three choices: **Light**, **Dark** and **System** (default, follows `prefers-color-scheme`). Shown as a labelled radio group in the user menu, never as a single cycling icon, so the current state is always visible.
- Components use **semantic tokens** only (for example `--bg`, `--surface`, `--text`, `--text-2`, `--border`, `--rail-bg`, `--rail-text`, `--accent`, `--focus`). No hex values in `app.css`. Today the rail reuses `--ink` as a background; it gets its own `--rail-bg` token.
- Dark values are set under `[data-theme="dark"]` on `<html>`, and `color-scheme` is set to match so native inputs and scrollbars follow.
- Every text pair meets 4.5:1 and non-text UI 3:1 in both themes; the dark hex values are added to the palette table in the build PR after contrast checks. Teal and amber are re-tuned for dark backgrounds rather than reused.
- The choice is stored in `localStorage` per browser and applied before first paint by a small static script (the CSP allows no inline script), so there is no flash of the wrong theme, including on the login page.
