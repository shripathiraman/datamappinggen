# ADR-0008: React Flow for the lineage diagram

- **Status:** Superseded by [ADR-0009](0009-reuse-prototype-lineage-screen.md) on 2026-12-22 (React Flow stays the fallback)
- **Date:** 2026-12-22
- **Deciders:** Shripathi
- **Milestone:** MVP2 (E23)

## Context

E23 draws lineage as dataset cards joined column to column, with zoom, a mini-map and path highlighting. The app already has a hand-written SVG diagram for flows (`NodeChain`, US-2005). It draws small fixed-height cards with one line per hop, and has no zoom, pan, mini-map or lines that end at a row inside a card. The frontend has had no diagram dependency so far.

## Decision

1. **Library:** use React Flow (`@xyflow/react`, MIT) for the lineage diagram only. It supports React 19 and provides zoom, pan, fit, a mini-map and several connection points per card.
2. **Layout:** place cards ourselves, in columns by distance from the starting dataset (sources left, targets right). No separate layout library.
3. **Loading:** the lineage diagram and the library load on demand, so other pages do not carry them.
4. **Data:** the diagram is drawn from saved mappings through the lineage API. A new dataset-level endpoint reuses the field lineage traversal (US-702). No table, column or migration is added.
5. **Flow page unchanged:** `NodeChain` stays as it is. Moving it to React Flow would be a separate decision.

## Consequences

- **Positive:** zoom, pan and mini-map come ready-made, so the work goes into cards, highlighting and rules.
- **Negative:** the app has two ways of drawing diagrams, which must be kept looking alike through the shared design tokens.
- **Negative:** one more dependency to update. It brings a few small packages of its own, including `zustand`.
- **Negative:** a drawn diagram is weak for screen readers, so the Table view stays as the full text alternative.

## Alternatives considered

- **Extend `NodeChain`:** no new dependency, but zoom, pan, mini-map and row-level lines would all be written and tested by hand.
- **Mermaid or Graphviz pictures:** quick to draw, but no per-column clicks, highlighting or search.
