# ADR-0009: Reuse the prototype lineage screen

- **Status:** Accepted
- **Date:** 2026-12-22
- **Deciders:** Shripathi
- **Milestone:** MVP2 (E23)
- **Supersedes:** [ADR-0008](0008-lineage-diagram-library.md)

## Context

ADR-0008 chose React Flow for the lineage diagram. Later the same day it turned out that Shripathi already has a working lineage page, in a separate prototype copy of this app. It uses the same React frontend and the same look, and draws cards, column lines, path highlighting and zoom with its own HTML and SVG code. Its server part is TypeScript, while this app uses FastAPI and Postgres (ADR-0001).

## Decision

1. **Screen:** move the prototype's lineage screen into this app and build E23 on it. React Flow is not added.
2. **Server:** write the lineage API in FastAPI, reusing the field lineage traversal (US-702). No prototype server code is moved over.
3. **Check first:** before the move (US-2302), try the prototype's drawing code with 50 datasets and 500 lines. If it can't meet US-2306, use React Flow as described in ADR-0008.
4. **Same bar as other code:** the moved code gets the usual review and tests.
5. **Kept from ADR-0008:** cards are placed in columns by our own code, the diagram loads on demand, there is no database change, and the flow page's `NodeChain` stays as it is.

## Consequences

- **Positive:** the screen the user already likes is the starting point, and no new dependency is needed.
- **Negative:** the mini-map (US-2305) and keyboard access to lines (US-2306) must be written by hand.
- **Negative:** we maintain the zoom and drawing code ourselves. How it behaves with large tables is covered by the check below.

## Result of the check (2026-12-23)

The prototype's `LineageGraph` was tried with 50 datasets of 20 columns and 500 lines, all cards open, in headless Chromium without a GPU. The second column slows the processor down 4 times, to stand in for a weak laptop.

| | Normal speed | 4 times slower |
|---|---|---|
| Open the diagram | 0.1–0.2 s | 0.4 s |
| Click a column to highlight its path | 0.2 s | 0.9 s |
| One step of a drag or zoom, as written | 17 ms | 68 ms |
| One step of a drag or zoom, after the change below | 17 ms | 37 ms |

**Decision:** reuse the prototype's drawing code; React Flow is not needed. One change is required in the move (US-2302): panning and zooming must move the drawing directly instead of redrawing every line at each step.

## Alternatives considered

- **React Flow (ADR-0008):** brings a mini-map and tested zoom, but means rebuilding a screen that already works. It stays the fallback.
