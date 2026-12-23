import { ChevronDown, ChevronRight, Braces, Brackets } from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { treeRows } from "../api/fieldTree";
import {
  DATASET_KIND_LABEL,
  SYSTEM_KIND_LABEL,
  type TreeDataset,
  type TreeField,
  type TreeSystem,
} from "../api/types";
import { DATASET_KIND_ICON } from "../pages/SystemDetailPage";
import { SYSTEM_KIND_ICON } from "../pages/SystemsPage";
import { SensitiveBadge } from "./SensitiveBadge";

export type SelectedNode =
  | { kind: "system"; key: string; system: TreeSystem }
  | { kind: "dataset"; key: string; system: TreeSystem; dataset: TreeDataset }
  | { kind: "field"; key: string; system: TreeSystem; dataset: TreeDataset; field: TreeField };

export const systemKey = (id: string) => `system:${id}`;
export const datasetKey = (id: string) => `dataset:${id}`;
export const fieldKey = (id: string) => `field:${id}`;

/** Format data_type with length or precision/scale (e.g. `varchar(120)`, `decimal(10,2)`). */
export function formatFieldType(f: Pick<TreeField, "data_type" | "length" | "precision" | "scale">): string {
  if (f.length != null) return `${f.data_type}(${f.length})`;
  if (f.precision != null) {
    return f.scale != null ? `${f.data_type}(${f.precision},${f.scale})` : `${f.data_type}(${f.precision})`;
  }
  return f.data_type;
}

export function fieldConstraintsText(f: Pick<TreeField, "nullable" | "is_key" | "missing_in_source">): string[] {
  const parts: string[] = [];
  if (!f.nullable) parts.push("Not null");
  if (f.is_key) parts.push("Key");
  if (f.missing_in_source) parts.push("Missing");
  return parts;
}

/** Collect every expandable node key in the tree for "Expand all". */
export function collectExpandableKeys(systems: TreeSystem[]): Set<string> {
  const keys = new Set<string>();
  for (const s of systems) {
    if (s.datasets.length > 0) keys.add(systemKey(s.id));
    for (const d of s.datasets) {
      if (d.fields.length > 0) keys.add(datasetKey(d.id));
      const parentIds = new Set(d.fields.map((f) => f.parent_field_id).filter(Boolean));
      for (const f of d.fields) {
        if (parentIds.has(f.id)) keys.add(fieldKey(f.id));
      }
    }
  }
  return keys;
}

/** Collect ancestor keys of every matched node so filtered trees auto-expand to every match. */
export function collectMatchedAncestorKeys(systems: TreeSystem[]): Set<string> {
  const keys = new Set<string>();
  for (const s of systems) {
    let sysHasMatch = false;
    for (const d of s.datasets) {
      let dsHasMatch = d.matched;
      const byId = new Map(d.fields.map((f) => [f.id, f]));
      for (const f of d.fields) {
        if (!f.matched) continue;
        dsHasMatch = true;
        let cur: TreeField | undefined = f;
        while (cur?.parent_field_id) {
          keys.add(fieldKey(cur.parent_field_id));
          cur = byId.get(cur.parent_field_id);
        }
      }
      if (dsHasMatch) {
        sysHasMatch = true;
        if (d.fields.some((f) => f.matched)) {
          keys.add(datasetKey(d.id));
        }
      }
    }
    if (sysHasMatch) {
      keys.add(systemKey(s.id));
    }
  }
  return keys;
}

interface FlatRow {
  key: string;
  parentKey: string | null;
  depth: number;
  hasChildren: boolean;
  isExpanded: boolean;
  matched: boolean;
  node: SelectedNode;
}

function buildFlatRows(systems: TreeSystem[], expandedIds: ReadonlySet<string>): FlatRow[] {
  const rows: FlatRow[] = [];
  for (const s of systems) {
    const sKey = systemKey(s.id);
    const sHasChildren = s.datasets.length > 0;
    const sExpanded = sHasChildren && expandedIds.has(sKey);
    rows.push({
      key: sKey,
      parentKey: null,
      depth: 0,
      hasChildren: sHasChildren,
      isExpanded: sExpanded,
      matched: s.matched,
      node: { kind: "system", key: sKey, system: s },
    });
    if (!sExpanded) continue;

    for (const d of s.datasets) {
      const dKey = datasetKey(d.id);
      const dHasChildren = d.fields.length > 0;
      const dExpanded = dHasChildren && expandedIds.has(dKey);
      rows.push({
        key: dKey,
        parentKey: sKey,
        depth: 1,
        hasChildren: dHasChildren,
        isExpanded: dExpanded,
        matched: d.matched,
        node: { kind: "dataset", key: dKey, system: s, dataset: d },
      });
      if (!dExpanded) continue;

      const collapsedFields = new Set<string>();
      for (const f of d.fields) {
        if (!expandedIds.has(fieldKey(f.id))) collapsedFields.add(f.id);
      }
      const fRows = treeRows(d.fields, collapsedFields);
      for (const { field: f, depth, hasChildren } of fRows) {
        const fKey = fieldKey(f.id);
        const fParentKey = f.parent_field_id ? fieldKey(f.parent_field_id) : dKey;
        rows.push({
          key: fKey,
          parentKey: fParentKey,
          depth: 2 + depth,
          hasChildren,
          isExpanded: hasChildren && expandedIds.has(fKey),
          matched: f.matched,
          node: { kind: "field", key: fKey, system: s, dataset: d, field: f },
        });
      }
    }
  }
  return rows;
}

/** Highlight case-insensitive substring matches for `q` without dangerouslySetInnerHTML. */
export function HighlightText({ text, query }: { text: string; query: string }) {
  const trimmed = query.trim();
  if (!trimmed) return <>{text}</>;
  const lower = text.toLowerCase();
  const qLower = trimmed.toLowerCase();
  const idx = lower.indexOf(qLower);
  if (idx === -1) return <>{text}</>;
  const before = text.slice(0, idx);
  const match = text.slice(idx, idx + trimmed.length);
  const after = text.slice(idx + trimmed.length);
  return (
    <>
      {before}
      <mark className="cat-match">{match}</mark>
      {after}
    </>
  );
}

export function CatalogueTree({
  systems,
  filtered,
  query,
  expandedIds,
  selectedKey,
  onToggleExpand,
  onSelect,
}: {
  systems: TreeSystem[];
  filtered: boolean;
  query: string;
  expandedIds: ReadonlySet<string>;
  selectedKey: string | null;
  onToggleExpand: (key: string, force?: boolean) => void;
  onSelect: (node: SelectedNode) => void;
}) {
  const rows = useMemo(() => buildFlatRows(systems, expandedIds), [systems, expandedIds]);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const activeFocusKey = useMemo(() => {
    if (focusedKey && rows.some((r) => r.key === focusedKey)) return focusedKey;
    if (selectedKey && rows.some((r) => r.key === selectedKey)) return selectedKey;
    return rows[0]?.key ?? null;
  }, [focusedKey, selectedKey, rows]);

  function focusRow(key: string) {
    setFocusedKey(key);
    requestAnimationFrame(() => {
      const el = rowRefs.current.get(key);
      el?.focus();
      el?.scrollIntoView({ block: "nearest" });
    });
  }

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (rows.length === 0) return;
    const idx = rows.findIndex((r) => r.key === activeFocusKey);
    const current = rows[idx >= 0 ? idx : 0];
    if (!current) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = rows[Math.min(rows.length - 1, idx + 1)];
      if (next) focusRow(next.key);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = rows[Math.max(0, idx - 1)];
      if (prev) focusRow(prev.key);
    } else if (e.key === "Home") {
      e.preventDefault();
      if (rows[0]) focusRow(rows[0].key);
    } else if (e.key === "End") {
      e.preventDefault();
      const last = rows[rows.length - 1];
      if (last) focusRow(last.key);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      if (current.hasChildren && !current.isExpanded) {
        onToggleExpand(current.key, true);
      } else if (current.isExpanded) {
        const next = rows[idx + 1];
        if (next && next.parentKey === current.key) focusRow(next.key);
      }
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (current.hasChildren && current.isExpanded) {
        onToggleExpand(current.key, false);
      } else if (current.parentKey) {
        focusRow(current.parentKey);
      }
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(current.node);
    }
  }

  return (
    <div
      className="cat-tree"
      role="tree"
      aria-label="Catalogue hierarchy"
      onKeyDown={handleKeyDown}
    >
      {rows.map((row) => {
        const isSelected = row.key === selectedKey;
        const isDimmed = filtered && !row.matched;
        const { node } = row;

        return (
          <div
            key={row.key}
            ref={(el) => {
              if (el) rowRefs.current.set(row.key, el);
              else rowRefs.current.delete(row.key);
            }}
            role="treeitem"
            aria-level={row.depth + 1}
            aria-expanded={row.hasChildren ? row.isExpanded : undefined}
            aria-selected={isSelected}
            tabIndex={row.key === activeFocusKey ? 0 : -1}
            className={`cat-row cat-row--${node.kind}${isSelected ? " cat-row--selected" : ""}${isDimmed ? " cat-row--dimmed" : ""}`}
            onClick={() => {
              setFocusedKey(row.key);
              onSelect(node);
            }}
            onDoubleClick={() => {
              if (row.hasChildren) onToggleExpand(row.key);
            }}
          >
            <div className="cat-row__main">
              {row.depth > 0 && (
                <span className="cat-guides" aria-hidden>
                  {Array.from({ length: row.depth }).map((_, i) => (
                    <span key={i} className="cat-guide" />
                  ))}
                </span>
              )}
              {row.hasChildren ? (
                <button
                  type="button"
                  className="tree-toggle"
                  aria-label={`${row.isExpanded ? "Collapse" : "Expand"} ${node.kind === "field" ? node.field.name : node.kind === "dataset" ? node.dataset.name : node.system.name}`}
                  tabIndex={-1}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleExpand(row.key);
                  }}
                >
                  {row.isExpanded ? <ChevronDown aria-hidden size={16} /> : <ChevronRight aria-hidden size={16} />}
                </button>
              ) : (
                <span className="tree-toggle" aria-hidden />
              )}

              <RowIcon node={node} hasChildren={row.hasChildren} />

              {node.kind === "system" && (
                <>
                  <span className="cat-row__title cat-row__title--strong">
                    <HighlightText text={node.system.name} query={query} />
                  </span>
                  {node.system.description && (
                    <span className="cat-row__snippet">{node.system.description}</span>
                  )}
                </>
              )}

              {node.kind === "dataset" && (
                <>
                  <span className="cat-row__title cat-row__title--strong">
                    <HighlightText text={node.dataset.name} query={query} />
                  </span>
                  {node.dataset.physical_name && (
                    <code className="cat-row__phys">
                      <HighlightText text={node.dataset.physical_name} query={query} />
                    </code>
                  )}
                </>
              )}

              {node.kind === "field" && (
                <>
                  <code className="cat-row__field">
                    <HighlightText
                      text={node.field.is_array && !node.field.name.endsWith("[]") ? `${node.field.name}[]` : node.field.name}
                      query={query}
                    />
                  </code>
                  {node.field.business_name && (
                    <span className="business-name">
                      <HighlightText text={node.field.business_name} query={query} />
                    </span>
                  )}
                  {node.field.description && (
                    <span className="cat-row__snippet">{node.field.description}</span>
                  )}
                </>
              )}
            </div>

            <div className="cat-row__meta">
              {node.kind === "system" && (
                <>
                  <span>{SYSTEM_KIND_LABEL[node.system.kind]}</span>
                  <span aria-hidden>·</span>
                  <span className="num">
                    {node.system.dataset_count ?? node.system.datasets.length}{" "}
                    {(node.system.dataset_count ?? node.system.datasets.length) === 1 ? "dataset" : "datasets"}
                  </span>
                </>
              )}
              {node.kind === "dataset" && (
                <>
                  <span>{DATASET_KIND_LABEL[node.dataset.kind]}</span>
                  <span aria-hidden>·</span>
                  <span className="num">
                    {node.dataset.field_count ?? node.dataset.fields.length}{" "}
                    {(node.dataset.field_count ?? node.dataset.fields.length) === 1 ? "field" : "fields"}
                  </span>
                </>
              )}
              {node.kind === "field" && (
                <>
                  <code className="cat-row__type">{formatFieldType(node.field)}</code>
                  {node.field.sensitive && <SensitiveBadge compact />}
                  {fieldConstraintsText(node.field).map((c) => (
                    <span key={c} className={c === "Missing" ? "cat-row__warn" : undefined}>
                      <span aria-hidden> · </span>
                      {c}
                    </span>
                  ))}
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function RowIcon({ node, hasChildren }: { node: SelectedNode; hasChildren: boolean }) {
  if (node.kind === "system") {
    const Icon = SYSTEM_KIND_ICON[node.system.kind];
    return <Icon aria-hidden size={16} className="cat-row__icon" />;
  }
  if (node.kind === "dataset") {
    const Icon = DATASET_KIND_ICON[node.dataset.kind];
    return <Icon aria-hidden size={16} className="cat-row__icon" />;
  }
  if (node.field.is_array) return <Brackets aria-hidden size={15} className="cat-row__icon" />;
  if (hasChildren) return <Braces aria-hidden size={15} className="cat-row__icon" />;
  return null;
}
