# ADR-0005: Directed Flow Edges (N:1, 1:N) and Dedicated Hop Transform Steps

- **Status:** Accepted
- **Date:** 2026-12-16
- **Deciders:** Shripathi
- **Milestone:** MVP2

## Context

In MVP1, a `Flow` consists of an ordered linear chain of `FlowNode` records (`position 1..n`), and `Mapping` records are constrained strictly to adjacent nodes (`N -> N+1`). While this covers basic linear flows, enterprise integrations and warehouse pipelines require:

- **Multi-source (`N:1`):** Multiple source datasets feeding a single target dataset (e.g., via `join` or `lookup`).
- **Multi-target (`1:N`) & Branching:** One source dataset fanning out to multiple target datasets or routing conditionally (`split`).
- **Dataset-level operations:** `join`, `filter`, `aggregate`, and `split` operate at the dataset/stream grain rather than belonging on individual target field rows.

## Decision

1. **Preserve Backward Compatibility for Linear Flows:** Existing MVP1 linear flows (`position 1..n` without explicit edges or transform steps) continue to work unchanged as implicit sequential hops.
2. **Introduce `FlowEdge` (Directed Hop Graph):**
   - Replace the strict linear-only adjacency assumption with directed `FlowEdge` records (`flow_id`, `source_node_id`, `target_node_id`, `edge_label`, `condition_expr`), allowing DAG topologies (`N:1` convergence, `1:N` fan-out, and conditional branches) while rejecting cycles on save (`422`).
   - A logical **Hop** is defined by a target `FlowNode` and its incoming `FlowEdge`(s) (or a source-to-target edge pair).
   - A flow is either linear (`flow.branching = false`: hops are adjacent `position`s) or branching (`flow.branching = true`: hops are exactly its `FlowEdge` rows, possibly none). *(2026-12-18)* The flag, not the presence of edges, decides, so removing a branching flow's last edge never silently resurrects position hops; every reader (hop summaries, mapping adjacency, node guards, Excel export, workspace metrics, the UI) follows it. The switch is lossless: the first `POST /flows/{id}/edges` on an implicit flow first materialises the position chain as edges, so existing hops and their mappings survive and the new edge is cycle-checked against them. Nodes that no edge touches have no hops; the UI flags them rather than hiding them.
3. **Introduce `HopTransformStep` (Dataset-Level Shaping):**
   - Attach an ordered list (`position 1..k`) of `HopTransformStep` records to a hop (`flow_id`, `target_node_id`).
   - Supported `step_type` values: `join`, `filter`, `aggregate`, `split`.
   - Store structured parameters in `step_spec` (`JSONB`) alongside a plain-English `summary` (required) so both Business Analysts and Engineers have unambiguous specifications:
     - `join`: `{ "join_type": "inner|left|right|full", "left_dataset_id": "...", "right_dataset_id": "...", "on": [{"left_field_id": "...", "right_field_id": "..."}] }`
     - `filter`: `{ "predicate": "..." }`
     - `aggregate`: `{ "group_by_field_ids": ["..."], "aggregations": [{"alias": "...", "func": "sum|count|min|max|avg", "source_field_id": "..."}] }`
     - `split`: `{ "routes": [{"target_node_id": "...", "condition": "..."}] }`
4. **Keep `Mapping` Field-Level and Declarative:**
   - `Mapping` remains a declarative specification (not an ETL runtime engine) mapping target fields from source fields across any incoming source node of that hop, or from named outputs produced by an `aggregate` step.

## Consequences

- **Positive:** Dataset-level joins, filters, aggregations, and split routing are defined once per hop instead of duplicated across every target column row.
- **Positive:** Impact analysis (`E7`) automatically captures join keys, filter predicates, and group-by columns as step-level dependencies.
- **Negative:** Flow diagram (`NodeChain`) and Excel export/import (`E5`/`E8`) must support multi-edge topologies and an optional `Transform Steps` sheet.
