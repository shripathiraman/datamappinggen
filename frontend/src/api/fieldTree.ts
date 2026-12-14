/** A field with its parent link (ADR-0002): enough to lay fields out as a tree. */
export interface TreeField {
  id: string;
  parent_field_id: string | null;
}

export interface TreeRow<F extends TreeField> {
  field: F;
  depth: number;
  hasChildren: boolean;
}

/** Depth-first rows from parent links; siblings keep the server's order. Collapsed parents hide their children. */
export function treeRows<F extends TreeField>(fields: F[], collapsed: ReadonlySet<string> = new Set()): TreeRow<F>[] {
  const ids = new Set(fields.map((f) => f.id));
  const children = new Map<string | null, F[]>();
  for (const f of fields) {
    // A parent missing from the list can't happen today; show such a field at top level anyway.
    const key = f.parent_field_id && ids.has(f.parent_field_id) ? f.parent_field_id : null;
    children.set(key, [...(children.get(key) ?? []), f]);
  }
  const rows: TreeRow<F>[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const f of children.get(parent) ?? []) {
      const hasChildren = children.has(f.id);
      rows.push({ field: f, depth, hasChildren });
      if (hasChildren && !collapsed.has(f.id)) walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}
