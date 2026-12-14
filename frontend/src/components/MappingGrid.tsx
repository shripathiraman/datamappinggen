import { ArrowRight, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { useSearchParams } from "react-router";
import { errorText } from "../api/client";
import { treeRows, type TreeRow } from "../api/fieldTree";
import { hopApi, pastedCells, resolveSources, type Hop, type HopField, type Mapping, type MappingRow } from "../api/mappings";
import type { Flow, FlowNode } from "../api/types";

/** Short node name for the hop picker: "2. POST /orders", or "2. API" before a dataset is linked. */
const shortName = (n: FlowNode) => `${n.position}. ${n.dataset?.name ?? n.node_type}`;

/** A not-yet-saved mapping, shown while its first save is on the way. */
const draft = (targetFieldId: string): Mapping => ({
  id: `draft:${targetFieldId}`,
  target_field_id: targetFieldId,
  source_field_ids: [],
  transform_type: "direct",
  rule: null,
  audit: { created_at: "", created_by: null, updated_at: "", updated_by: null },
});

const typeLabel = (f: HopField) => (f.length !== null ? `${f.data_type}(${f.length})` : f.data_type);

/**
 * US-401: the flow's hops (node N → node N+1) and the mapping grid of the selected one.
 * The selected hop lives in the URL (`?hop=<target node id>`), so "Open mapping" links land on it.
 */
export function MappingSection({ flow, canWrite }: { flow: Flow; canWrite: boolean }) {
  const [params, setParams] = useSearchParams();
  const hops = useMemo(() => {
    const pairs: [FlowNode, FlowNode][] = [];
    flow.nodes.forEach((t, i) => {
      const s = flow.nodes[i - 1];
      if (s) pairs.push([s, t]);
    });
    return pairs;
  }, [flow.nodes]);
  const wanted = params.get("hop");
  const selected = hops.find(([, t]) => t.id === wanted) ?? hops[0];
  const highlight = params.get("mapping");

  function choose(targetId: string) {
    setParams({ hop: targetId }, { replace: true });
  }

  return (
    <section aria-labelledby="mappings-heading" className="stack stack--tight">
      <h2 id="mappings-heading" className="section-title">
        Mappings
      </h2>
      {!selected ? (
        <div className="empty">
          <p>Add at least two nodes to map fields between them.</p>
        </div>
      ) : (
        <>
          {hops.length > 1 && (
            <ul className="hops" aria-label="Hops">
              {hops.map(([s, t]) => (
                <li key={t.id}>
                  <button type="button" className="hops__hop" aria-pressed={t.id === selected[1].id} onClick={() => choose(t.id)}>
                    {shortName(s)}
                    <ArrowRight aria-hidden size={14} />
                    <span className="sr-only"> to </span>
                    {shortName(t)}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <HopGrid
            // A relink or move gives a new hop: start clean rather than show stale rows.
            key={`${selected[0].id}:${selected[0].dataset_id}:${selected[1].id}:${selected[1].dataset_id}`}
            flowId={flow.id}
            source={selected[0]}
            target={selected[1]}
            canWrite={canWrite}
            highlight={highlight}
          />
        </>
      )}
    </section>
  );
}

interface GridProps {
  flowId: string;
  source: FlowNode;
  target: FlowNode;
  canWrite: boolean;
  highlight: string | null;
}

function HopGrid({ flowId, source, target, canWrite, highlight }: GridProps) {
  const [hop, setHop] = useState<Hop | null>(null);
  const [mappings, setMappings] = useState<Map<string, Mapping>>(new Map());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [rowErrors, setRowErrors] = useState<Map<string, string>>(new Map());
  const [notice, setNotice] = useState<string | null>(null);
  const [pasteProblems, setPasteProblems] = useState<string[]>([]);
  const highlighted = useRef<HTMLTableRowElement>(null);

  useEffect(() => {
    let current = true;
    hopApi.get(flowId, source.id, target.id).then(
      (h) => {
        if (!current) return;
        setHop(h);
        setMappings(new Map(h.mappings.map((m) => [m.target_field_id, m])));
      },
      (e) => current && setLoadError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, [flowId, source.id, target.id]);

  const rows = useMemo(() => (hop ? treeRows(hop.target_fields) : []), [hop]);
  const sourceById = useMemo(() => new Map((hop?.source_fields ?? []).map((f) => [f.id, f])), [hop]);
  const highlightTarget = highlight ? [...mappings.values()].find((m) => m.id === highlight)?.target_field_id : undefined;

  useEffect(() => {
    highlighted.current?.scrollIntoView({ block: "center" });
  }, [highlightTarget]);

  /**
   * Saves some rows in one call. The grid shows the new picks at once (so a second pick made
   * while the first is saving builds on it) and goes back to the old ones if the save fails.
   */
  async function save(changed: MappingRow[], done: string): Promise<void> {
    const ids = changed.map((r) => r.target_field_id);
    const before = new Map(ids.map((id) => [id, mappings.get(id)]));
    setMappings((old) => {
      const next = new Map(old);
      for (const r of changed) {
        const m = old.get(r.target_field_id);
        if (r.source_field_ids.length) next.set(r.target_field_id, { ...(m ?? draft(r.target_field_id)), source_field_ids: r.source_field_ids });
        else next.delete(r.target_field_id);
      }
      return next;
    });
    setSaving((s) => new Set([...s, ...ids]));
    setRowErrors((errs) => {
      const next = new Map(errs);
      ids.forEach((id) => next.delete(id));
      return next;
    });
    try {
      const fresh = await hopApi.save(flowId, source.id, target.id, changed);
      const byTarget = new Map(fresh.mappings.map((m) => [m.target_field_id, m]));
      // Only the saved rows take the server's answer, so overlapping saves can't undo each other.
      setMappings((old) => {
        const next = new Map(old);
        for (const id of ids) {
          const m = byTarget.get(id);
          if (m) next.set(id, m);
          else next.delete(id);
        }
        return next;
      });
      setNotice(done);
    } catch (err) {
      setMappings((old) => {
        const next = new Map(old);
        for (const [id, m] of before) {
          if (m) next.set(id, m);
          else next.delete(id);
        }
        return next;
      });
      const message = errorText(err);
      setRowErrors((errs) => new Map([...errs, ...ids.map((id) => [id, message] as const)]));
      setNotice(null);
    } finally {
      setSaving((s) => new Set([...s].filter((id) => !ids.includes(id))));
    }
  }

  /** AC4: an Excel column pasted into row `start` fills that row and the ones below it. */
  function paste(start: number, cells: string[]) {
    const changed: MappingRow[] = [];
    const problems: string[] = [];
    let overflow = 0;
    cells.forEach((cell, i) => {
      const row = rows[start + i];
      if (!row) {
        if (cell) overflow += 1;
        return;
      }
      if (!cell) return; // a blank cell leaves the row as it is
      const { ids, unknown } = resolveSources(cell, hop?.source_fields ?? []);
      if (unknown.length) problems.push(`${row.field.path}: no source field ${unknown.map((u) => `"${u}"`).join(", ")}`);
      else changed.push({ target_field_id: row.field.id, source_field_ids: ids });
    });
    if (overflow) problems.push(`${overflow} pasted ${overflow === 1 ? "line goes" : "lines go"} past the last row and ${overflow === 1 ? "was" : "were"} skipped.`);
    setPasteProblems(problems);
    if (changed.length) void save(changed, `Filled ${changed.length} ${changed.length === 1 ? "row" : "rows"} from the paste.`);
    else setNotice(null);
  }

  if (loadError) {
    return (
      <p className="alert alert--error" role="alert">
        {loadError}
      </p>
    );
  }
  if (!hop) return <p className="muted">Loading mappings…</p>;

  const unlinked = [source, target].filter((n) => !n.dataset);
  if (unlinked.length) {
    return (
      <div className="empty">
        <p>
          Link a dataset to {unlinked.map((n) => `node ${n.position}`).join(" and ")} to map this hop.
        </p>
      </div>
    );
  }
  if (rows.length === 0) {
    return (
      <div className="empty">
        <p>{target.dataset?.name} has no fields yet. Add them in the catalogue, then map them here.</p>
      </div>
    );
  }

  const mapped = rows.filter((r) => mappings.has(r.field.id)).length;
  const nested = rows.some((r) => r.depth > 0);
  return (
    <div className="stack stack--tight">
      <p className="muted">
        {mapped} of {rows.length} target fields mapped.
        {canWrite && " Type in a source cell to pick fields; Tab takes the highlighted one and moves down. Paste a column from Excel to fill rows."}
      </p>
      <div role="status" aria-live="polite">
        {notice && <p className="alert alert--ok">{notice}</p>}
      </div>
      {pasteProblems.length > 0 && (
        <div className="alert alert--warn" role="alert">
          <p>Some pasted rows were not filled:</p>
          <ul>
            {pasteProblems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="table-wrap">
        <table className="table mapping-grid" aria-label={`Mappings from ${shortName(source)} to ${shortName(target)}`}>
          <thead>
            <tr>
              <th scope="col">Target field ({target.dataset?.name})</th>
              <th scope="col">Type</th>
              <th scope="col">Source fields ({source.dataset?.name})</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => {
              const f = row.field;
              const m = mappings.get(f.id);
              const isHighlighted = f.id === highlightTarget;
              return (
                <tr key={f.id} ref={isHighlighted ? highlighted : undefined} className={isHighlighted ? "is-highlighted" : undefined}>
                  <th scope="row" className="mapping-grid__target">
                    <span className="tree-name" style={{ paddingInlineStart: `calc(${row.depth} * var(--space-5))` }}>
                      {nested && <span className="tree-toggle" aria-hidden />}
                      <code title={f.path}>{f.name}</code>
                      {f.is_array && (
                        <span className="tag tag--array" title="Array">
                          []<span className="sr-only"> array</span>
                        </span>
                      )}
                    </span>
                  </th>
                  <td>
                    <code>{typeLabel(f)}</code>
                  </td>
                  <td className="mapping-grid__source">
                    <SourceCell
                      row={row}
                      sources={hop.source_fields}
                      sourceById={sourceById}
                      selected={m?.source_field_ids ?? []}
                      readOnly={!canWrite}
                      busy={saving.has(f.id)}
                      error={rowErrors.get(f.id) ?? null}
                      onChange={(ids) => void save([{ target_field_id: f.id, source_field_ids: ids }], ids.length ? `Mapped ${f.path}.` : `Cleared ${f.path}.`)}
                      onPaste={(cells) => paste(i, cells)}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const MAX_SUGGESTIONS = 8;

interface CellProps {
  row: TreeRow<HopField>;
  sources: HopField[];
  sourceById: Map<string, HopField>;
  selected: string[];
  readOnly: boolean;
  busy: boolean;
  error: string | null;
  onChange: (ids: string[]) => void;
  onPaste: (cells: string[]) => void;
}

/** AC2: chips for the picked source fields and a type-ahead combobox to add more. */
function SourceCell({ row, sources, sourceById, selected, readOnly, busy, error, onChange, onPaste }: CellProps) {
  const target = row.field;
  const id = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const picked = selected.map((s) => sourceById.get(s)).filter((f): f is HopField => f !== undefined);

  const suggestions = useMemo(() => {
    if (!open) return [];
    const q = query.trim().toLowerCase();
    const taken = new Set(selected);
    const hits = sources.filter((f) => !taken.has(f.id) && f.path.toLowerCase().includes(q));
    // Names that start with the text first, then the rest in catalogue order.
    hits.sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)));
    return hits.slice(0, MAX_SUGGESTIONS);
  }, [open, query, selected, sources]);
  const current = suggestions[Math.min(active, suggestions.length - 1)];

  if (readOnly) {
    return picked.length ? (
      <span className="chips">
        {picked.map((f) => (
          <code key={f.id} className="chip">
            {f.path}
          </code>
        ))}
      </span>
    ) : (
      <span className="muted">Not mapped</span>
    );
  }

  function pick(f: HopField) {
    onChange([...selected, f.id]);
    setQuery("");
    setActive(0);
    setOpen(false);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (!open) setOpen(true);
        else setActive((a) => Math.min(a + 1, suggestions.length - 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        setActive((a) => Math.max(a - 1, 0));
        break;
      case "Enter":
        if (open && current) {
          e.preventDefault();
          pick(current);
        }
        break;
      case "Tab":
        // Excel-like: typed text commits its best match, then focus moves to the next row.
        if (query.trim() && current) pick(current);
        else setOpen(false);
        break;
      case "Escape":
        if (open || query) {
          e.preventDefault();
          setOpen(false);
          setQuery("");
        }
        break;
      case "Backspace":
        if (!query && selected.length) onChange(selected.slice(0, -1));
        break;
    }
  }

  function handlePaste(e: ClipboardEvent<HTMLInputElement>) {
    const text = e.clipboardData.getData("text/plain");
    if (!/[\r\n\t]/.test(text)) return; // plain text: type it as a search
    e.preventDefault();
    onPaste(pastedCells(text));
  }

  const listId = `${id}-list`;
  const optionId = (f: HopField) => `${id}-${f.id}`;
  return (
    <div className="source-cell" aria-busy={busy}>
      {picked.length > 0 && (
        <ul className="chips" aria-label={`Sources of ${target.path}`}>
          {picked.map((f) => (
            <li key={f.id} className="chip">
              <code>{f.path}</code>
              <button
                type="button"
                className="chip__remove"
                // Off the tab order so Tab walks the grid row by row; Backspace in the cell removes too.
                tabIndex={-1}
                aria-label={`Remove ${f.path} from ${target.path}`}
                onClick={() => onChange(selected.filter((s) => s !== f.id))}
              >
                <X aria-hidden size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        className="source-cell__input"
        type="text"
        role="combobox"
        aria-label={`Source for ${target.path}`}
        aria-expanded={open && suggestions.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && current ? optionId(current) : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        autoComplete="off"
        placeholder={picked.length ? "Add another" : "Pick a source field"}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(query.trim().length > 0)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        onPaste={handlePaste}
      />
      <ul id={listId} role="listbox" aria-label={`Source fields for ${target.path}`} className="combo__list" hidden={!open || suggestions.length === 0}>
        {suggestions.map((f) => (
          <li
            key={f.id}
            id={optionId(f)}
            role="option"
            aria-selected={f === current}
            className="combo__option"
            // mousedown, not click: keep focus in the input so blur doesn't close the list first.
            onMouseDown={(e) => {
              e.preventDefault();
              pick(f);
            }}
          >
            <code>{f.path}</code>
            <span className="muted">{typeLabel(f)}</span>
          </li>
        ))}
      </ul>
      {busy && <span className="source-cell__state">Saving…</span>}
      {error && (
        <span id={`${id}-error`} className="source-cell__error">
          {error}
        </span>
      )}
    </div>
  );
}
