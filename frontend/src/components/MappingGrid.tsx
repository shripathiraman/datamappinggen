import { ArrowRight, Check, ChevronLeft, ChevronRight, CircleHelp, FileUp, StickyNote, TriangleAlert, X } from "lucide-react";
import { forwardRef, useCallback, useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { errorText } from "../api/client";
import { treeRows, type TreeRow } from "../api/fieldTree";
import {
  hopApi,
  NO_SOURCE,
  pastedCells,
  resolveSources,
  ruleProblem,
  TRANSFORM_TYPES,
  type Hop,
  type HopField,
  type Mapping,
  type MappingSuggestion,
  type MappingWarning,
  type RowValue,
  type TransformType,
} from "../api/mappings";
import { completeness, flowEdges, selectedHop } from "../api/flows";
import { rulesApi, type Rule } from "../api/rules";
import type { Flow, FlowNode } from "../api/types";
import { Dialog, DirtyBar, useScrollSelectedIntoView } from "./Dialog";
import { HopNotes, HopNotesForm } from "./HopNotes";
import { MappingImport } from "./MappingImport";
import { RowQuestions } from "./RowQuestions";
import { LinkedRule, RuleTools } from "./RowRule";
import { SensitiveBadge } from "./SensitiveBadge";
import { Tabs } from "./Tabs";

/** Short node name for the hop picker: "2. POST /orders", or "2. API" before a dataset is linked. */
const shortName = (n: FlowNode) => `${n.position}. ${n.dataset?.name ?? n.node_type}`;

/** A not-yet-saved mapping, shown while its first save is on the way. */
const draft = (targetFieldId: string): Mapping => ({
  id: `draft:${targetFieldId}`,
  target_field_id: targetFieldId,
  source_field_ids: [],
  transform_type: "direct",
  rule: null,
  reusable_rule: null,
  note: null,
  open_question: false,
  mapped: false,
  warnings: [],
  audit: { created_at: "", created_by: null, updated_at: "", updated_by: null },
});

const UNMAPPED: RowValue = { source_field_ids: [], transform_type: "direct", rule: null, reusable_rule: null };
const valueOf = (m: Mapping | undefined): RowValue => (m ? { source_field_ids: m.source_field_ids, transform_type: m.transform_type, rule: m.rule, reusable_rule: m.reusable_rule } : UNMAPPED);
/** A direct row with no sources is "not mapped": saving it removes the mapping. */
const isUnmapped = (v: RowValue) => v.transform_type === "direct" && v.source_field_ids.length === 0;
/**
 * BUG-219: what a row with no picked sources says. Only a truly unmapped row (direct, no sources)
 * says "Not mapped"; an expression may need no source and counts as mapped.
 */
const noSourceText = (v: RowValue) =>
  isUnmapped(v) ? "Not mapped" : v.transform_type === "expression" ? "No source: an expression" : "No source picked yet";
/** US-405/US-2101: an unmapped row is only kept while it has a note, an open question, or question history. */
const isEmpty = (m: Mapping) => isUnmapped(valueOf(m)) && !m.note && !m.open_question && (m.question_count ?? 0) === 0;
/** A row's change in one save: its value (US-402) and/or its note and flag (US-405). */
type RowChange = Partial<RowValue> & { note?: string | null; open_question?: boolean };
const sameValue = (a: RowValue, b: RowValue) =>
  a.transform_type === b.transform_type && a.reusable_rule?.id === b.reusable_rule?.id && (a.rule ?? "") === (b.rule ?? "") && a.source_field_ids.join() === b.source_field_ids.join();

/**
 * US-402: applies one edit to a row. A second source on a direct row turns it into a concat (the
 * BA then writes the rule, or picks expression); a constant drops its sources. US-403: sources
 * pasted onto a "not needed" row mean it is mapped after all: it becomes direct, reason dropped.
 * Removing the last source of a concat or lookup clears the row (as on a direct row). Switching
 * to "not needed" never reuses the old transformation rule as the reason: the BA types one.
 */
function applyEdit(current: RowValue, patch: Partial<RowValue>): RowValue {
  const next = { ...current, ...patch };
  if (patch.reusable_rule) {
    // US-1701: the row takes the rule as it is.
    if (NO_SOURCE.has(next.transform_type)) next.source_field_ids = [];
    return next;
  }
  if (
    patch.transform_type === "not_needed" &&
    current.transform_type !== "not_needed" &&
    current.rule &&
    (next.rule ?? "").trim() === current.rule.trim()
  ) {
    next.rule = null;
  }
  if (
    patch.transform_type &&
    patch.transform_type !== "not_needed" &&
    current.transform_type === "not_needed" &&
    current.rule &&
    (next.rule ?? "").trim() === current.rule.trim()
  ) {
    // The reason isn't a rule: a constant or expression mustn't save it as its value.
    next.rule = null;
  }
  if (
    patch.source_field_ids?.length === 0 &&
    !patch.transform_type &&
    (current.transform_type === "concat" || current.transform_type === "lookup")
  ) {
    next.transform_type = "direct";
    next.rule = null;
    next.reusable_rule = null;
  }
  if (patch.source_field_ids?.length && !patch.transform_type && current.transform_type === "not_needed") {
    next.transform_type = "direct";
    next.rule = null;
  }
  if (patch.source_field_ids && !patch.transform_type && next.transform_type === "direct" && next.source_field_ids.length > 1) {
    next.transform_type = "concat";
  }
  if (NO_SOURCE.has(next.transform_type)) next.source_field_ids = [];
  return next;
}

/** "varchar(50)": the size from its column, unless the type already says it. */
const typeLabel = (f: HopField) => {
  if (f.data_type.includes("(")) return f.data_type;
  if (f.precision !== null) return `${f.data_type}(${f.precision},${f.scale ?? 0})`;
  return f.length !== null ? `${f.data_type}(${f.length})` : f.data_type;
};

interface SectionProps {
  flow: Flow;
  canWrite: boolean;
  /** The grid's live counts for a hop, so the diagram follows edits made here. */
  onCounts?: (targetNodeId: string, mapped: number, notNeeded: number, total: number, sourceNodeId?: string) => void;
  /** Called after each save the server confirmed, so the flow's Open questions list can follow. */
  onSaved?: () => void;
  /** US-2203: the flow after its hop's notes changed. */
  onNotes: (f: Flow) => void;
}

/**
 * US-401: the mapping grid of the selected hop. The hop lives in the URL (`?hop=<target node id>`),
 * so "Open mapping" links and the flow diagram's hops (US-304) land on it.
 */
export const MappingSection = forwardRef<HTMLHeadingElement, SectionProps>(function MappingSection({ flow, canWrite, onCounts, onSaved, onNotes }, headingRef) {
  const [params] = useSearchParams();
  const selected = selectedHop(flow.nodes, params.get("hop"), flowEdges(flow), params.get("src"));
  const highlight = params.get("mapping");
  // US-503: import a mappings file into the selected hop; each import reloads the grid.
  const [importing, setImporting] = useState(false);
  const [imports, setImports] = useState(0);
  const [editingNotes, setEditingNotes] = useState(false);
  const hop = selected && flow.hops.find((h) => h.source_node_id === selected[0].id && h.target_node_id === selected[1].id);
  const canImport = canWrite && selected !== undefined && selected[0].dataset !== null && selected[1].dataset !== null;

  return (
    <section aria-labelledby="mappings-heading" className="stack stack--tight">
      <div className="section-head">
        <h2 id="mappings-heading" className="section-title" ref={headingRef} tabIndex={-1}>
          Mappings
          {selected && (
            <span className="section-title__sub">
              {shortName(selected[0])}
              <ArrowRight aria-hidden size={16} />
              <span className="sr-only"> to </span>
              {shortName(selected[1])}
            </span>
          )}
        </h2>
        <div className="actions">
          {canWrite && hop && (
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setEditingNotes(true)}>
              {hop.filter || hop.join ? "Edit filter and join" : "Add filter and join"}
            </button>
          )}
          {canImport && (
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setImporting(true)}>
              <FileUp aria-hidden size={16} />
              Import from file
            </button>
          )}
        </div>
      </div>
      {hop && <HopNotes hop={hop} />}
      {selected && hop && (
        <Dialog
          open={editingNotes}
          variant="drawer"
          title={`Filter and join: ${shortName(selected[0])} to ${shortName(selected[1])}`}
          onClose={() => setEditingNotes(false)}
        >
          <HopNotesForm
            flowId={flow.id}
            hop={hop}
            onSaved={(f) => {
              setEditingNotes(false);
              onNotes(f);
            }}
          />
        </Dialog>
      )}
      {selected && (
        <Dialog open={importing} wide title={`Import mappings: ${shortName(selected[0])} to ${shortName(selected[1])}`} onClose={() => setImporting(false)}>
          <MappingImport
            flowId={flow.id}
            sourceNodeId={selected[0].id}
            targetNodeId={selected[1].id}
            projectId={flow.project_id}
            onImported={() => {
              setImports((n) => n + 1);
              onSaved?.();
            }}
          />
        </Dialog>
      )}
      {!selected ? (
        <div className="empty">
          <p>Add at least two nodes to map fields between them.</p>
        </div>
      ) : (
        <HopGrid
          // A relink or move gives a new hop: start clean rather than show stale rows.
          key={`${selected[0].id}:${selected[0].dataset_id}:${selected[1].id}:${selected[1].dataset_id}`}
          flowId={flow.id}
          projectId={flow.project_id}
          source={selected[0]}
          target={selected[1]}
          canWrite={canWrite}
          highlight={highlight}
          onCounts={onCounts}
          onSaved={onSaved}
          reload={imports}
        />
      )}
    </section>
  );
});

interface GridProps {
  flowId: string;
  projectId: string;
  source: FlowNode;
  target: FlowNode;
  canWrite: boolean;
  highlight: string | null;
  onCounts?: (targetNodeId: string, mapped: number, notNeeded: number, total: number, sourceNodeId?: string) => void;
  onSaved?: () => void;
  /** US-503: bumped after a file import; reloads the hop in place so unsaved drafts survive. */
  reload?: number;
}

function HopGrid({ flowId, projectId, source, target, canWrite, highlight, onCounts, onSaved, reload = 0 }: GridProps) {
  const [hop, setHop] = useState<Hop | null>(null);
  const [suggestions, setSuggestions] = useState<MappingSuggestion[]>([]);
  const [suggestionError, setSuggestionError] = useState<string | null>(null);
  const [applyingSuggestions, setApplyingSuggestions] = useState(false);
  /** US-1701: the project's reusable rules, for the side panel's picker. */
  const [rules, setRules] = useState<Rule[]>([]);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [mappings, setMappings] = useState<Map<string, Mapping>>(new Map());
  /** US-402: rows edited into a state that can't be saved yet (a concat with no rule). */
  const [drafts, setDrafts] = useState<Map<string, RowValue>>(new Map());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [questionReload, setQuestionReload] = useState(0);
  const [saving, setSaving] = useState<Set<string>>(new Set());
  /** The rows of the last save that succeeded, for the panel to say so. */
  const [savedIds, setSavedIds] = useState<string[]>([]);
  /** BUG-234: rows whose last save failed: why, and what was entered, for Try again. */
  const [failed, setFailed] = useState<Map<string, { message: string; change: RowChange }>>(new Map());
  const [notice, setNotice] = useState<string | null>(null);
  const [pasteProblems, setPasteProblems] = useState<string[]>([]);
  const highlighted = useRef<HTMLTableRowElement>(null);
  /** US-2003: the row whose editor is open in the side panel (a target field id). */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** BUG-233: the row (or none) to open once the user drops the unsaved question in the panel. */
  const [leaving, setLeaving] = useState<{ id: string | null; then?: () => void } | null>(null);
  /** Opens another row, or none, and does the rest. Asks first when a question in the panel has unsaved changes. */
  const select = useCallback(
    (id: string | null, then?: () => void) => {
      if (id !== selectedId && document.querySelector(".mapping-panel [data-dirty='true']")) {
        setLeaving({ id, then });
        return;
      }
      setSelectedId(id);
      then?.();
    },
    [selectedId],
  );
  /** Asks the panel to move focus into its editor (Enter on a row, Tab from the last row's source). */
  const [focusRequest, setFocusRequest] = useState<{ id: string } | null>(null);
  const rowEls = useRef(new Map<number, HTMLTableRowElement>());
  const tbodyRef = useScrollSelectedIntoView(selectedId);
  /** Latest save number per row: an older save's answer or rollback must not undo a newer save. */
  const saveSeq = useRef(new Map<string, number>());
  /** What the server last confirmed per row: a failed save goes back to this. */
  const confirmed = useRef(new Map<string, Mapping>());
  /** The number of the save that `confirmed` holds, per row. */
  const confirmedSeq = useRef(new Map<string, number>());
  /** What was sent per row and isn't confirmed: the row's next save sends it again, so a failed save loses nothing. */
  const unsaved = useRef(new Map<string, RowChange>());

  useEffect(() => {
    let current = true;
    hopApi.get(flowId, source.id, target.id).then(
      (h) => {
        if (!current) return;
        setHop(h);
        const loaded = new Map(h.mappings.map((m) => [m.target_field_id, m]));
        confirmed.current = new Map(loaded);
        setMappings(loaded);
        if (canWrite && h.source_node.dataset && h.target_node.dataset) {
          hopApi.suggestions(flowId, source.id, target.id).then(
            (matches) => current && setSuggestions(matches),
            (e) => current && setSuggestionError(errorText(e)),
          );
        }
      },
      (e) => current && setLoadError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, [canWrite, flowId, source.id, target.id, reload, questionReload]);

  useEffect(() => {
    if (!canWrite) return;
    let current = true;
    rulesApi.list(projectId).then(
      (r) => current && setRules(r),
      (e) => current && setRulesError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, [canWrite, projectId]);

  const rows = useMemo(() => (hop ? treeRows(hop.target_fields) : []), [hop]);
  const sourceLeaves = useMemo(() => treeRows(hop?.source_fields ?? []).filter((r) => !r.hasChildren), [hop]);
  const sourceById = useMemo(() => new Map((hop?.source_fields ?? []).map((f) => [f.id, f])), [hop]);
  const highlightTarget = highlight ? [...mappings.values()].find((m) => m.id === highlight)?.target_field_id : undefined;

  // "Open mapping" links land on their row with its editor open ("adjust state on prop change").
  // Once per link: a later rollback or reload that brings the row back must not move the panel.
  const [landedOn, setLandedOn] = useState<string | null>(null);
  if (highlight && highlightTarget && highlight !== landedOn) {
    setLandedOn(highlight);
    setSelectedId(highlightTarget);
  }
  useEffect(() => {
    highlighted.current?.scrollIntoView({ block: "center" });
  }, [highlightTarget]);
  // The panel lies over the page, so Escape closes it from anywhere: focus is never stuck behind it
  // (WCAG 2.4.11). The panel, the rows and an open dialog handle their own Escape.
  useEffect(() => {
    if (!selectedId) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]")) select(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId, select]);
  const selectedIndex = selectedId ? rows.findIndex((r) => r.field.id === selectedId) : -1;
  const selectedRow = selectedIndex >= 0 ? rows[selectedIndex] : undefined;

  // US-304: only leaf fields count (a parent object is done when its children are); the
  // diagram's count for this hop follows the grid.
  const leaves = rows.filter((r) => !r.hasChildren);
  // US-403: "not needed" rows are complete but aren't mappings.
  // US-405: a row that only holds a note or an open question isn't a mapping either.
  // US-2104: a row with an Open question record does not count as mapped until resolved.
  const leafMappings = leaves
    .map((r) => mappings.get(r.field.id))
    .filter((m): m is Mapping => m !== undefined && !isUnmapped(valueOf(m)) && (m.open_question_count ?? 0) === 0);
  const notNeededCount = leafMappings.filter((m) => m.transform_type === "not_needed").length;
  const mappedCount = leafMappings.length - notNeededCount;
  useEffect(() => {
    if (hop && source.dataset && target.dataset) onCounts?.(target.id, mappedCount, notNeededCount, leaves.length, source.id);
  }, [hop, mappedCount, notNeededCount, leaves.length, target.id, source.id, source.dataset, target.dataset, onCounts]);

  // US-2204: source columns this hop drops. For information only: completeness ignores them.
  const usedSources = new Set([...mappings.values()].flatMap((m) => m.source_field_ids));
  const unusedSources = sourceLeaves.filter((r) => !usedSources.has(r.field.id));

  /** What the grid and panel show of a row: also what isn't saved. */
  const valueFor = (id: string): RowValue => drafts.get(id) ?? valueOf({ ...draft(id), ...mappings.get(id), ...failed.get(id)?.change });
  const noteFor = (id: string) => ({ note: null, ...mappings.get(id), ...failed.get(id)?.change }).note;
  const isUnsaved = (id: string) => drafts.has(id) || failed.has(id);

  function setDraft(id: string, value: RowValue | null) {
    setDrafts((old) => {
      const next = new Map(old);
      if (value) next.set(id, value);
      else next.delete(id);
      return next;
    });
  }

  /** Drops what a failed save of the row left: all of it, or all but the note when only its value changes. */
  function dropFailed(id: string, keepNote = false) {
    const row = failed.get(id);
    if (!row) return;
    const change = keepNote && row.change.note !== undefined ? { note: row.change.note } : null;
    if (change) unsaved.current.set(id, change);
    else unsaved.current.delete(id);
    setFailed((old) => {
      const next = new Map(old);
      if (change) next.set(id, { ...row, change });
      else next.delete(id);
      return next;
    });
  }

  /**
   * US-402: one edit of a row (sources, type or rule). A row that passes the API's checks is saved;
   * one that doesn't yet (a concat with no rule) waits in `drafts` with a hint instead.
   */
  function edit(field: HopField, patch: Partial<RowValue>) {
    const saved = valueOf(mappings.get(field.id));
    const next = applyEdit(valueFor(field.id), patch);
    dropFailed(field.id, true);
    if (ruleProblem(next)) {
      setDraft(field.id, next);
      return;
    }
    if (isUnmapped(next) && !mappings.has(field.id)) {
      // A rule typed on a row with nothing mapped yet waits for its first source.
      setDraft(field.id, next.rule ? next : null);
      return;
    }
    setDraft(field.id, null);
    if (sameValue(next, saved)) return;
    const done = isUnmapped(next)
      ? `Cleared ${field.path}.`
      : next.transform_type === "not_needed"
        ? `Marked ${field.path} as not needed.`
        : patch.source_field_ids
          ? `Mapped ${field.path}.`
          : `Saved ${field.path} as ${next.transform_type}.`;
    void save(new Map([[field.id, next]]), done);
  }

  /** The current `edit`, for an answer that arrives after the row changed (US-1701). */
  const latestEdit = useRef(edit);
  useEffect(() => {
    latestEdit.current = edit;
  });

  /**
   * US-405: sets a row's note or open-question flag. Its sources, type and rule stay as saved
   * (a half-done draft keeps waiting); an unmapped row is kept while it has either one.
   */
  function annotate(field: HopField, patch: { note?: string | null; open_question?: boolean }) {
    const done =
      patch.open_question === true
        ? `Flagged ${field.path} as an open question.`
        : patch.open_question === false
          ? `Resolved the open question on ${field.path}.`
          : patch.note
            ? `Saved the note on ${field.path}.`
            : `Removed the note on ${field.path}.`;
    // Sources left out: the server keeps its own, so a stale copy here can't undo another edit.
    void save(new Map([[field.id, patch]]), done);
  }

  /**
   * Saves some rows in one call. The grid shows the new values at once (so a second pick made
   * while the first is saving builds on it). A row whose save fails goes to `failed`.
   */
  async function save(changes: Map<string, RowChange>, done: string): Promise<void> {
    const ids = [...changes.keys()];
    const changed = new Map([...changes].map(([id, v]) => [id, { ...unsaved.current.get(id), ...v }]));
    changed.forEach((v, id) => unsaved.current.set(id, v));
    const tokens = new Map(ids.map((id) => [id, (saveSeq.current.get(id) ?? 0) + 1]));
    tokens.forEach((n, id) => saveSeq.current.set(id, n));
    const latest = (id: string) => saveSeq.current.get(id) === tokens.get(id);
    setMappings((old) => {
      const next = new Map(old);
      for (const [id, v] of changed) {
        const m: Mapping = { ...(old.get(id) ?? draft(id)), ...v, warnings: [] };
        if (isEmpty(m)) next.delete(id);
        else next.set(id, m);
      }
      return next;
    });
    setSaving((s) => new Set([...s, ...ids]));
    setFailed((old) => new Map([...old].filter(([id]) => !changed.has(id))));
    try {
      const rows = [...changed].map(([target_field_id, { reusable_rule, ...v }]) => {
        // US-1701: the link is sent only when this edit changes it, and a linked row sends just
        // its sources, so an old copy here can't undo a link or a text changed by someone else.
        const id = reusable_rule?.id;
        const known = [confirmed.current.get(target_field_id), mappings.get(target_field_id)];
        if (reusable_rule === undefined || known.every((m) => m?.reusable_rule?.id === id)) {
          const { transform_type, rule, ...rest } = v;
          return { target_field_id, ...rest, ...(!id && { transform_type, rule }) };
        }
        return { target_field_id, ...v, rule_id: id ?? null };
      });
      const fresh = await hopApi.save(flowId, source.id, target.id, rows);
      const byTarget = new Map(fresh.mappings.map((m) => [m.target_field_id, m]));
      // An older save answering late must not replace what a newer one confirmed.
      for (const [id, n] of tokens) {
        if (n < (confirmedSeq.current.get(id) ?? 0)) continue;
        confirmedSeq.current.set(id, n);
        if (latest(id)) unsaved.current.delete(id);
        const m = byTarget.get(id);
        if (m) confirmed.current.set(id, m);
        else confirmed.current.delete(id);
      }
      // Only the saved rows take the server's answer, so overlapping saves can't undo each other.
      setMappings((old) => {
        const next = new Map(old);
        for (const id of ids.filter(latest)) {
          const m = byTarget.get(id);
          if (m) next.set(id, m);
          else next.delete(id);
        }
        return next;
      });
      if (ids.some(latest)) setNotice(done);
      setSavedIds(ids);
      onSaved?.();
    } catch (err) {
      const current = ids.filter(latest);
      setMappings((old) => {
        const next = new Map(old);
        for (const id of current) {
          const m = confirmed.current.get(id);
          if (m) next.set(id, m);
          else next.delete(id);
        }
        return next;
      });
      const message = errorText(err);
      setFailed((old) => new Map([...old, ...current.map((id) => [id, { message, change: changed.get(id)! }] as const)]));
      if (current.length) setNotice(null);
    } finally {
      // A row stays busy while a newer save of it is still running.
      const current = ids.filter(latest);
      setSaving((s) => new Set([...s].filter((id) => !current.includes(id))));
    }
  }

  /** AC4: an Excel column pasted into row `start` fills that row and the ones below it. */
  function paste(start: number, cells: string[]) {
    const changed = new Map<string, RowValue>();
    const held: [string, RowValue][] = [];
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
      if (!ids.length && !unknown.length) return; // only separators (",", ";"): treat as blank
      if (valueFor(row.field.id).transform_type === "constant") {
        problems.push(`${row.field.path}: a constant takes no source fields, so this row was skipped`);
        return;
      }
      if (unknown.length) {
        problems.push(`${row.field.path}: no source field ${unknown.map((u) => `"${u}"`).join(", ")}`);
        return;
      }
      const next = applyEdit(valueFor(row.field.id), { source_field_ids: ids });
      const problem = ruleProblem(next);
      if (problem) {
        held.push([row.field.id, next]);
        problems.push(`${row.field.path}: ${problem}. Finish it in its row to save it.`);
      } else changed.set(row.field.id, next);
    });
    held.forEach(([id]) => dropFailed(id, true));
    if (held.length) setDrafts((old) => new Map([...old, ...held]));
    if (overflow) problems.push(`${overflow} pasted ${overflow === 1 ? "line goes" : "lines go"} past the last row and ${overflow === 1 ? "was" : "were"} skipped.`);
    setPasteProblems(problems);
    if (changed.size) {
      setDrafts((old) => new Map([...old].filter(([id]) => !changed.has(id))));
      void save(changed, `Filled ${changed.size} ${changed.size === 1 ? "row" : "rows"} from the paste.`);
    }
    else setNotice(null);
  }

  /** Focuses row `i` (which selects it) and keeps it in view inside the grid's scroll box. */
  function focusRow(i: number) {
    const j = Math.max(0, Math.min(i, rows.length - 1));
    select(rows[j]!.field.id, () => rowEls.current.get(j)?.focus());
  }

  /** US-2003 AC3: arrows move between rows, Enter edits the row in the panel, Esc closes it. */
  function onRowKey(e: KeyboardEvent<HTMLTableRowElement>, i: number) {
    if (e.target !== e.currentTarget) return;
    const page = Math.max(1, Math.floor((e.currentTarget.closest(".mapping-grid-wrap")?.clientHeight ?? 400) / e.currentTarget.offsetHeight) - 1);
    const moves: Record<string, number> = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1, PageDown: i + page, PageUp: i - page };
    if (e.key in moves) {
      e.preventDefault();
      focusRow(moves[e.key]!);
    } else if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      const id = rows[i]!.field.id;
      select(id, () => setFocusRequest({ id }));
    } else if (e.key === "Escape" && selectedId) {
      e.preventDefault();
      select(null);
    }
  }

  /** AC3: Ctrl+V on a focused row fills it and the rows below, as pasting into its source did. */
  function onRowPaste(e: ClipboardEvent<HTMLTableSectionElement>) {
    const tr = e.target instanceof HTMLTableRowElement ? e.target : null;
    if (!canWrite || !tr) return;
    const i = [...rowEls.current].find(([, el]) => el === tr)?.[0];
    if (i === undefined) return;
    e.preventDefault();
    paste(i, pastedCells(e.clipboardData.getData("text/plain")));
  }

  /**
   * Tab in the panel's source box: the next row that takes sources opens, with its source box
   * focused, so a column is filled top to bottom without leaving the keyboard.
   */
  function tabNext(i: number): boolean {
    for (let j = i + 1; j < rows.length; j++) {
      const id = rows[j]!.field.id;
      if (NO_SOURCE.has(valueFor(id).transform_type)) continue;
      select(id, () => {
        setFocusRequest({ id });
        rowEls.current.get(j)?.scrollIntoView({ block: "nearest" });
      });
      return true;
    }
    return false;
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

  const nested = rows.some((r) => r.depth > 0);
  const fitWarned = rows.filter(
    (r) => !isUnsaved(r.field.id) && (mappings.get(r.field.id)?.warnings.some((w) => w.kind !== "missing_in_source") ?? false),
  ).length;
  const missingWarned = rows.filter(
    (r) => !isUnsaved(r.field.id) && (mappings.get(r.field.id)?.warnings.some((w) => w.kind === "missing_in_source") ?? false),
  ).length;
  const percent = completeness(mappedCount + notNeededCount, leaves.length);
  const availableSuggestions = canWrite
    ? suggestions.filter(
        ({ target_field_id: id, source_field_id }) =>
          !drafts.has(id) &&
          !saving.has(id) &&
          !mappings.get(id)?.mapped &&
          // Applying them again retries many rows at once, but must not replace another source.
          (!failed.has(id) || valueFor(id).source_field_ids.join() === source_field_id),
      )
    : [];

  async function applySuggestions() {
    const changed = new Map<string, RowChange>();
    for (const suggestion of availableSuggestions) {
      const current = valueFor(suggestion.target_field_id);
      const next = applyEdit(current, { source_field_ids: [suggestion.source_field_id] });
      if (!ruleProblem(next)) changed.set(suggestion.target_field_id, next);
    }
    if (!changed.size) return;
    setApplyingSuggestions(true);
    try {
      await save(changed, `Applied ${changed.size} name ${changed.size === 1 ? "suggestion" : "suggestions"}.`);
    } finally {
      setApplyingSuggestions(false);
    }
  }
  return (
    <div className="stack stack--tight">
      <div className="grid-summary">
        <p className="muted">
          {mappedCount} of {leaves.length} target fields mapped
          {notNeededCount > 0 && `, ${notNeededCount} not needed`}
          {nested && " (parent objects aren't counted)"}.{percent !== null && ` ${percent}% complete.`}
        </p>
        {unusedSources.length > 0 && (
          <details className="grid-tips">
            <summary>
              {unusedSources.length} source {unusedSources.length === 1 ? "field" : "fields"} not used
            </summary>
            <ul className="unused-sources" aria-label="Source fields not used">
              {unusedSources.map(({ field }) => (
                <li key={field.id}>
                  <code>{field.path}</code> {typeLabel(field)}
                </li>
              ))}
            </ul>
          </details>
        )}
        {canWrite && (
          // US-2004: tips fold away so the grid starts higher on a laptop screen.
          <details className="grid-tips">
            <summary>Editing tips</summary>
            <p>
              Select a row to edit it on the side; arrow keys move between rows and Enter edits. In the source box, Tab takes the highlighted field and moves down. Paste a column from Excel on a row to fill the rows below it.
            </p>
          </details>
        )}
      </div>
      {fitWarned > 0 && (
        <p className="mapping-warnings__summary">
          <TriangleAlert aria-hidden size={16} /> {fitWarned} {fitWarned === 1 ? "row has" : "rows have"} a type or length warning. They are saved; check them before go-live.
        </p>
      )}
      {missingWarned > 0 && (
        <p className="mapping-warnings__summary">
          <TriangleAlert aria-hidden size={16} /> {missingWarned} {missingWarned === 1 ? "row uses" : "rows use"} a field missing in source.
        </p>
      )}
      {canWrite && suggestionError && (
        <p className="alert alert--warn" role="status">Name suggestions are unavailable: {suggestionError}</p>
      )}
      {availableSuggestions.length > 0 && (
        // US-2004: one line above the grid; the matches fold open on demand.
        <div className="suggest-bar" role="group" aria-label="Name-based mapping suggestions">
          <details className="suggest-bar__list">
            <summary>
              {availableSuggestions.length} exact field-name {availableSuggestions.length === 1 ? "match" : "matches"} found for unmapped target fields.
            </summary>
            <ul aria-label="Suggested field matches">
              {availableSuggestions.slice(0, 5).map((suggestion) => (
                <li key={suggestion.target_field_id}>
                  <code>{suggestion.target_path}</code> ← <code>{suggestion.source_path}</code>
                </li>
              ))}
              {availableSuggestions.length > 5 && <li>And {availableSuggestions.length - 5} more matches.</li>}
            </ul>
          </details>
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => void applySuggestions()} disabled={applyingSuggestions}>
            {applyingSuggestions ? "Applying suggestions…" : `Apply all ${availableSuggestions.length} suggestions`}
          </button>
        </div>
      )}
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
      <div className="mapping-workspace">
        <div className="table-wrap mapping-grid-wrap">
          <table className="table mapping-grid" aria-label={`Mappings from ${shortName(source)} to ${shortName(target)}`}>
            <colgroup>
              <col className="mapping-grid__col-target" />
              <col className="mapping-grid__col-type" />
              <col className="mapping-grid__col-transform" />
              <col />
              <col className="mapping-grid__col-status" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Target field ({target.dataset?.name})</th>
                <th scope="col">Type</th>
                <th scope="col">Transformation</th>
                <th scope="col">Source fields ({source.dataset?.name})</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody ref={tbodyRef} onPaste={onRowPaste}>
              {rows.map((row, i) => {
                const f = row.field;
                const m = mappings.get(f.id);
                const value = valueFor(f.id);
                const meta = TRANSFORM_TYPES.find((t) => t.value === value.transform_type) ?? TRANSFORM_TYPES[0]!;
                const picked = value.source_field_ids.map((s) => sourceById.get(s)).filter((s): s is HopField => s !== undefined);
                const isHighlighted = f.id === highlightTarget && (!selectedRow || selectedRow.field.id === highlightTarget);
                const isSelected = f.id === selectedRow?.field.id;
                const classes = [isHighlighted && "is-highlighted", isSelected && "is-selected"].filter(Boolean).join(" ");
                return (
                  <tr
                    key={f.id}
                    ref={(el) => {
                      if (el) rowEls.current.set(i, el);
                      else rowEls.current.delete(i);
                      if (isHighlighted) highlighted.current = el;
                    }}
                    data-path={f.path}
                    className={classes || undefined}
                    // Roving focus: one row is in the Tab order; arrow keys move between rows.
                    tabIndex={i === (selectedIndex >= 0 ? selectedIndex : 0) ? 0 : -1}
                    aria-current={isSelected || undefined}
                    onClick={() => select(f.id)}
                    onKeyDown={(e) => onRowKey(e, i)}
                  >
                    <th scope="row" className="mapping-grid__target">
                      <span className="tree-name" style={{ paddingInlineStart: `calc(${row.depth} * var(--space-4))` }}>
                        <code title={f.path}>{f.name}</code>
                        {f.is_array && (
                          <span className="tag tag--array" title="Array">
                            []<span className="sr-only"> array</span>
                          </span>
                        )}
                        {f.sensitive && <SensitiveBadge compact />}
                        {f.business_name && (
                          <span className="business-name" title={f.business_name}>
                            {f.business_name}
                          </span>
                        )}
                      </span>
                    </th>
                    <td>
                      <code title={typeLabel(f)}>{typeLabel(f)}</code>
                    </td>
                    {value.reusable_rule ? (
                      <td title={`${meta.label}, ${value.reusable_rule.name}: ${value.rule}`}>
                        {meta.label} <span className="tag">{value.reusable_rule.name}</span> {value.reusable_rule.sensitive && <SensitiveBadge compact />} <code>{value.rule}</code>
                      </td>
                    ) : (
                      <td title={value.rule ? `${meta.label}: ${value.rule}` : meta.label}>{meta.label}</td>
                    )}
                    <td className="mapping-grid__source">
                      {NO_SOURCE.has(value.transform_type) ? (
                        <span className="muted">{value.transform_type === "constant" ? "No source: a constant" : "No source: not needed"}</span>
                      ) : picked.length ? (
                        <ul className="row-sources" aria-label={`Sources of ${f.path}`} title={picked.map((s) => s.path).join(", ")}>
                          {picked.map((s) => (
                            <li key={s.id}>
                              <code>{s.path}</code>
                              {s.sensitive && <SensitiveBadge compact />}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="muted" title={value.rule ?? undefined}>
                          {noSourceText(value)}
                        </span>
                      )}
                    </td>
                    <td className="mapping-grid__status">
                      <RowStatus
                        value={value}
                        isParent={row.hasChildren}
                        saving={saving.has(f.id)}
                        error={failed.get(f.id)?.message ?? null}
                        draft={drafts.has(f.id)}
                        warned={!isUnsaved(f.id) && (m?.warnings.length ?? 0) > 0}
                        question={m?.open_question ?? false}
                        note={noteFor(f.id)}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {selectedRow && (
          <RowPanel
            key={selectedRow.field.id}
            flowId={flowId}
            projectId={projectId}
            rules={rules}
            rulesError={rulesError}
            onRuleCreated={(r) => setRules((old) => [...old, r])}
            row={selectedRow}
            hop={hop}
            sourceById={sourceById}
            mapping={mappings.get(selectedRow.field.id)}
            value={valueFor(selectedRow.field.id)}
            draft={isUnsaved(selectedRow.field.id)}
            pending={drafts.has(selectedRow.field.id) ? ruleProblem(valueFor(selectedRow.field.id)) : null}
            canWrite={canWrite}
            busy={saving.has(selectedRow.field.id)}
            error={failed.get(selectedRow.field.id)?.message ?? null}
            note={noteFor(selectedRow.field.id)}
            onRetry={() => void save(new Map([[selectedRow.field.id, {}]]), `Saved ${selectedRow.field.path}.`)}
            onUndo={() => {
              dropFailed(selectedRow.field.id);
              setDraft(selectedRow.field.id, null);
            }}
            saved={savedIds.includes(selectedRow.field.id)}
            focusRequest={focusRequest}
            onFocused={() => setFocusRequest(null)}
            onEdit={(patch) => latestEdit.current(selectedRow.field, patch)}
            onAnnotate={(patch) => annotate(selectedRow.field, patch)}
            onQuestionChanged={() => {
              setQuestionReload((n) => n + 1);
              onSaved?.();
            }}
            onDiscard={() => setDraft(selectedRow.field.id, null)}
            onPaste={(cells) => paste(selectedIndex, cells)}
            onTabNext={() => tabNext(selectedIndex)}
            onCancel={() => rowEls.current.get(selectedIndex)?.focus()}
            onClose={() => {
              const el = rowEls.current.get(selectedIndex);
              select(null, () => el?.focus({ preventScroll: true }));
            }}
            index={selectedIndex}
            total={rows.length}
            onStep={(delta) => {
              const next = rows[selectedIndex + delta];
              if (next) select(next.field.id);
            }}
            dirtyBar={
              leaving && (
                <DirtyBar
                  closing={leaving.id === null}
                  onKeep={() => setLeaving(null)}
                  onDiscard={() => {
                    setLeaving(null);
                    setSelectedId(leaving.id);
                    leaving.then?.();
                  }}
                />
              )
            }
          />
        )}
      </div>
    </div>
  );
}

const STATUS_LABEL = { error: "Save failed", saving: "Saving…", draft: "Not saved", not_needed: "Not needed", mapped: "Mapped", unmapped: "Not mapped", parent: "Parent" } as const;

/** US-2003: a row's state at a glance: one word, plus icons for warnings, questions and notes. */
function RowStatus(props: {
  value: RowValue;
  isParent: boolean;
  saving: boolean;
  error: string | null;
  draft: boolean;
  warned: boolean;
  question: boolean;
  note: string | null;
}) {
  const { value, isParent, saving, error, draft, warned, question, note } = props;
  const state: keyof typeof STATUS_LABEL = error
    ? "error"
    : saving
      ? "saving"
      : draft
        ? "draft"
        : value.transform_type === "not_needed"
          ? "not_needed"
          : !isUnmapped(value)
            ? "mapped"
            : isParent
              ? "parent"
              : "unmapped";
  return (
    <span className="row-status" data-state={state} title={error ?? undefined}>
      <span className="row-status__label">{STATUS_LABEL[state]}</span>
      {warned && (
        <span className="row-status__icon row-status__icon--warn" title="Type or length warning">
          <TriangleAlert aria-hidden size={14} />
          <span className="sr-only">, warning</span>
        </span>
      )}
      {question && (
        <span className="row-status__icon row-status__icon--question" title="Open question">
          <CircleHelp aria-hidden size={14} />
          <span className="sr-only">, open question</span>
        </span>
      )}
      {note && (
        <span className="row-status__icon" title={`Note: ${note}`}>
          <StickyNote aria-hidden size={14} />
          <span className="sr-only">, has a note</span>
        </span>
      )}
    </span>
  );
}

/** BUG-233: a row has no Save button, so its panel says what is saved. */
const SAVE_STATE = {
  typing: "Not saved yet. Press Enter or leave the box to save.",
  saving: "Saving…",
  error: "Not saved. What you entered is still here.",
  draft: "Not saved yet. The row isn't complete.",
  saved: "All changes to this row are saved.",
  idle: "Changes to this row are saved as you make them.",
} as const;

interface PanelProps {
  flowId: string;
  projectId: string;
  rules: Rule[];
  rulesError: string | null;
  onRuleCreated: (r: Rule) => void;
  row: TreeRow<HopField>;
  hop: Hop;
  sourceById: Map<string, HopField>;
  mapping: Mapping | undefined;
  value: RowValue;
  /** The row's note, saved or not. */
  note: string | null;
  /** The row has an edit that isn't saved yet. */
  draft: boolean;
  pending: string | null;
  canWrite: boolean;
  busy: boolean;
  /** Why the last save failed. */
  error: string | null;
  onRetry: () => void;
  onUndo: () => void;
  /** The row's last edit was saved just now. */
  saved: boolean;
  focusRequest: { id: string } | null;
  /** The panel has moved focus as asked: the request is spent. */
  onFocused: () => void;
  onEdit: (patch: Partial<RowValue>) => void;
  onAnnotate: (patch: { note?: string | null; open_question?: boolean }) => void;
  onQuestionChanged: () => void;
  onDiscard: () => void;
  onPaste: (cells: string[]) => void;
  onTabNext: () => boolean;
  onCancel: () => void;
  onClose: () => void;
  index: number;
  total: number;
  onStep: (delta: -1 | 1) => void;
  dirtyBar: ReactNode;
}

/**
 * US-2003: the selected row's editor in a non-modal right-side detail drawer matching the US-1203
 * drawer chrome (full height, sticky header, record pager, slide-in motion). Keeping it non-modal
 * lets the grid stay full-width with zero reflow while Arrow keys and direct row clicks keep working.
 */
function RowPanel({ flowId, projectId, rules, rulesError, onRuleCreated, row, hop, sourceById, mapping, value, note, draft, pending, canWrite, busy, error, onRetry, onUndo, saved, focusRequest, onFocused, onEdit, onAnnotate, onQuestionChanged, onDiscard, onPaste, onTabNext, onCancel, onClose, index, total, onStep, dirtyBar }: PanelProps) {
  const f = row.field;
  const headingId = useId();
  const panel = useRef<HTMLElement>(null);
  /** The saved rule and note at the time of typing: the text typed over them isn't saved yet. New ones replace it. */
  const [typedOver, setTypedOver] = useState<string | null>(null);
  const inBoxes = `${value.rule}\n${note}`;
  const typing = typedOver === inBoxes;
  const setTyping = (on: boolean) => setTypedOver(on ? inBoxes : null);
  const saveState: keyof typeof SAVE_STATE = typing ? "typing" : busy ? "saving" : error ? "error" : draft ? "draft" : saved ? "saved" : "idle";
  // Saved before US-402: a direct mapping with several sources. Left as it was, flagged.
  const legacy = !pending && mapping?.transform_type === "direct" && mapping.source_field_ids.length > 1;

  useEffect(() => {
    if (!focusRequest || focusRequest.id !== f.id) return;
    const el = panel.current?.querySelector<HTMLElement>(".source-cell__input") ?? panel.current?.querySelector<HTMLElement>("select, input, button:not(.mapping-panel__close)");
    el?.focus();
    onFocused();
  }, [focusRequest, f.id, onFocused]);

  /** Try again and Undo take their own buttons away: a keyboard user goes on from the panel's heading. */
  const heading = useRef<HTMLHeadingElement>(null);
  function settle(action: () => void) {
    if (document.activeElement?.closest(".dialog__dirty-bar")) heading.current?.focus();
    action();
  }

  // US-1701: linking or detaching replaces the rule's controls, so focus moves to the new ones.
  const ruleGroup = useRef<HTMLDivElement>(null);
  const relinked = useRef(false);
  const linkedId = value.reusable_rule?.id;
  useEffect(() => {
    if (!relinked.current) return;
    relinked.current = false;
    ruleGroup.current?.querySelector<HTMLElement>("textarea, button")?.focus();
  }, [linkedId]);
  function relink(patch: Partial<RowValue>) {
    relinked.current = true;
    onEdit(patch);
  }
  const link = (r: Rule) => relink({ reusable_rule: { id: r.id, name: r.name }, transform_type: r.transform_type, rule: r.rule });

  return (
    <aside
      ref={panel}
      className="mapping-panel"
      aria-labelledby={headingId}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <div className="dialog__head">
        <div className="mapping-panel__title">
          <h3 id={headingId} ref={heading} tabIndex={-1}>
            <span className="sr-only">Edit mapping for </span>
            <code>{f.path}</code>
          </h3>
          <p className="muted">
            <code>{typeLabel(f)}</code> in {hop.target_node.dataset?.name}
          </p>
          {f.business_name && <p className="business-name">{f.business_name}</p>}
          {f.sensitive && (
            <p>
              <SensitiveBadge />
            </p>
          )}
        </div>
        <div className="dialog__head-actions">
          {total > 1 && (
            <div className="dialog__pager" aria-label="Record navigation">
              <span className="dialog__pager-count">
                {index + 1} / {total}
              </span>
              <button
                type="button"
                className="btn btn--ghost btn--icon"
                onClick={() => onStep(-1)}
                disabled={index <= 0}
                aria-label="Previous record"
                title="Previous record"
              >
                <ChevronLeft aria-hidden size={18} />
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--icon"
                onClick={() => onStep(1)}
                disabled={index >= total - 1}
                aria-label="Next record"
                title="Next record"
              >
                <ChevronRight aria-hidden size={18} />
              </button>
            </div>
          )}
          <button type="button" className="btn btn--ghost btn--icon mapping-panel__close" aria-label="Close row editor" onClick={onClose}>
            <X aria-hidden size={18} />
          </button>
        </div>
      </div>
      {dirtyBar}
      {error && (
        <div className="dialog__dirty-bar dialog__dirty-bar--error">
          <span role="alert">Save failed: {error}</span>
          {/* Focus stays where it is, so leaving a box with new text doesn't save it before the click. */}
          <div className="dialog__dirty-actions" onMouseDown={(e) => e.preventDefault()}>
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => settle(onUndo)}>
              Undo
            </button>
            <button type="button" className="btn btn--primary btn--sm" onClick={() => settle(onRetry)}>
              Try again
            </button>
          </div>
        </div>
      )}
      <div className="dialog__body mapping-panel__body">
        <Tabs
          key={f.id}
          label={`Sections for ${f.path}`}
          tabs={[
            {
              name: "Mapping",
              panel: (
                <div className="stack">
                  {canWrite && (
                    <p className="save-state" data-state={saveState}>
                      {saveState === "saved" && <Check aria-hidden size={14} />}
                      {SAVE_STATE[saveState]}
                    </p>
                  )}
                  <div className="mapping-panel__group" ref={ruleGroup}>
                    <p className="mapping-panel__label">Transformation</p>
                    {value.reusable_rule ? (
                      <LinkedRule path={f.path} value={value} readOnly={!canWrite} pending={pending} onDetach={() => relink({ reusable_rule: null })} onUndo={onDiscard} />
                    ) : (
                      <>
                        <TransformCell
                          field={f}
                          value={value}
                          readOnly={!canWrite}
                          pending={pending}
                          legacy={legacy}
                          onChange={onEdit}
                          savedRule={mapping?.rule ?? null}
                          onDiscard={onDiscard}
                          onTyping={setTyping}
                        />
                        {canWrite && (
                          <RuleTools
                            path={f.path}
                            projectId={projectId}
                            value={value}
                            pending={pending !== null}
                            rules={rules}
                            onPick={link}
                            onCreated={(r) => {
                              onRuleCreated(r);
                              link(r);
                            }}
                          />
                        )}
                      </>
                    )}
                    {rulesError && <span className="transform-cell__hint">Reusable rules are unavailable: {rulesError}</span>}
                  </div>
                  <div className="mapping-panel__group">
                    <p className="mapping-panel__label">Source fields ({hop.source_node.dataset?.name})</p>
                    {NO_SOURCE.has(value.transform_type) ? (
                      <span className="muted">{value.transform_type === "constant" ? "No source: a constant" : "No source: not needed"}</span>
                    ) : (
                      <SourceCell
                        row={row}
                        sources={hop.source_fields}
                        sourceById={sourceById}
                        selected={value.source_field_ids}
                        emptyText={noSourceText(value)}
                        emptyTitle={value.rule}
                        readOnly={!canWrite}
                        busy={busy}
                        onChange={(ids) => onEdit({ source_field_ids: ids })}
                        onPaste={onPaste}
                        onTabNext={onTabNext}
                      />
                    )}
                    {mapping && !draft && <Warnings target={f.path} warnings={mapping.warnings} sourceById={sourceById} />}
                  </div>
                  <AllowedValues fields={[f, ...hop.source_fields.filter((s) => value.source_field_ids.includes(s.id))]} />
                  <div className="mapping-panel__group">
                    <p className="mapping-panel__label">Notes</p>
                    <NoteCell field={f} note={note} openQuestion={mapping?.open_question ?? false} readOnly={!canWrite} onChange={onAnnotate} onTyping={setTyping} />
                  </div>
                </div>
              ),
            },
            {
              name:
                mapping && (mapping.question_count ?? 0) > 0
                  ? `Questions (${mapping.open_question_count ?? 0})`
                  : "Questions",
              panel: (
                <RowQuestions
                  mappingId={mapping && !mapping.id.startsWith("draft:") ? mapping.id : null}
                  row={{ flowId, sourceNodeId: hop.source_node.id, targetNodeId: hop.target_node.id, fieldId: f.id }}
                  readOnly={!canWrite}
                  onChanged={onQuestionChanged}
                />
              ),
            },
          ]}
        />
      </div>
    </aside>
  );
}

/** US-2202: the allowed values of the row's target and source fields; nothing when none has any. */
function AllowedValues({ fields }: { fields: HopField[] }) {
  const withValues = fields.filter((f) => f.allowed_values);
  if (!withValues.length) return null;
  return (
    <div className="mapping-panel__group">
      <p className="mapping-panel__label">Allowed values</p>
      <dl className="allowed-values" aria-label="Allowed values">
        {withValues.map((f) => (
          <div key={f.id}>
            <dt>
              {f === fields[0] ? "Target" : "Source"} <code>{f.path}</code>
            </dt>
            <dd>{f.allowed_values}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** US-404: a row's type and length warnings, under its sources. Shown, never blocking. */
function Warnings({ target, warnings, sourceById }: { target: string; warnings: MappingWarning[]; sourceById: Map<string, HopField> }) {
  if (!warnings.length) return null;
  return (
    <ul className="mapping-warnings" aria-label={`Warnings for ${target}`}>
      {warnings.map((w, i) => {
        const source = w.source_field_id ? sourceById.get(w.source_field_id) : undefined;
        return (
          <li key={i} className="mapping-warning" data-kind={w.kind}>
            <TriangleAlert aria-hidden size={14} />
            <span>
              <strong>{w.kind === "type" ? "Type" : "Length"}:</strong> {source && <code>{source.name}</code>} {w.message}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

const MAX_SUGGESTIONS = 8;

interface CellProps {
  row: TreeRow<HopField>;
  sources: HopField[];
  sourceById: Map<string, HopField>;
  selected: string[];
  /** Read-only text when nothing is picked (BUG-219), with the rule on hover. */
  emptyText: string;
  emptyTitle: string | null;
  readOnly: boolean;
  busy: boolean;
  onChange: (ids: string[]) => void;
  onPaste: (cells: string[]) => void;
  /** Tab: open the next row's source box. False when there is no next row. */
  onTabNext: () => boolean;
}

/** AC2: chips for the picked source fields and a type-ahead combobox to add more. */
function SourceCell({ row, sources, sourceById, selected, emptyText, emptyTitle, readOnly, busy, onChange, onPaste, onTabNext }: CellProps) {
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
          <span key={f.id} className="chip">
            <code>{f.path}</code>
            {f.sensitive && <SensitiveBadge compact />}
          </span>
        ))}
      </span>
    ) : (
      <span className="muted" title={emptyTitle ?? undefined}>
        {emptyText}
      </span>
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
      case "Tab": {
        // Excel-like: typed text commits its best match, then focus moves to the next row's
        // source cell (past that row's transformation, which Shift+Tab reaches).
        if (query.trim() && current) pick(current);
        else setOpen(false);
        if (e.shiftKey) break;
        if (onTabNext()) e.preventDefault();
        break;
      }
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
        <ul className="chips" aria-label={`Picked sources of ${target.path}`}>
          {picked.map((f) => (
            <li key={f.id} className="chip">
              <code>{f.path}</code>
              {f.sensitive && <SensitiveBadge compact />}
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
    </div>
  );
}

interface TransformProps {
  field: HopField;
  value: RowValue;
  readOnly: boolean;
  /** Why the row's edit isn't saved yet, or null. */
  pending: string | null;
  legacy: boolean;
  onChange: (patch: Partial<RowValue>) => void;
  /** The rule as saved on the server, which Undo puts back in the box. */
  savedRule: string | null;
  onDiscard: () => void;
  /** Whether the box holds text that isn't saved yet. */
  onTyping: (typing: boolean) => void;
}

/** US-402: the transformation type and its rule. The rule is saved on Enter or when it loses focus. */
function TransformCell({ field, value, readOnly, pending, legacy, onChange, savedRule, onDiscard, onTyping }: TransformProps) {
  const id = useId();
  const ruleRef = useRef<HTMLTextAreaElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  /** Esc dropped the typed text: the blur that follows must not save it. */
  const cancelled = useRef(false);
  const [text, setText] = useState(value.rule ?? "");
  // A saved or reverted rule replaces what's in the box (React's "adjust state on prop change").
  const [shown, setShown] = useState(value.rule);
  if (shown !== value.rule) {
    setShown(value.rule);
    setText(value.rule ?? "");
  }
  const meta = TRANSFORM_TYPES.find((t) => t.value === value.transform_type) ?? TRANSFORM_TYPES[0]!;

  if (readOnly) {
    return (
      <span className="transform-cell transform-cell--read">
        <span className="tag">{meta.label}</span>
        {value.rule && <code className="transform-cell__rule">{value.rule}</code>}
      </span>
    );
  }

  const commit = () => {
    onTyping(false);
    if (text.trim() !== (value.rule ?? "").trim()) onChange({ rule: text.trim() || null });
  };
  const hintId = `${id}-hint`;
  return (
    <div className="transform-cell">
      <select
        aria-label={`Transformation for ${field.path}`}
        value={value.transform_type}
        onChange={(e) => {
          const type = e.target.value as TransformType;
          onChange({ transform_type: type, rule: text.trim() || null });
          if (type !== "direct" && (!text.trim() || (type === "not_needed" && value.transform_type !== "not_needed"))) ruleRef.current?.focus();
        }}
      >
        {TRANSFORM_TYPES.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
      </select>
      <textarea
        ref={ruleRef}
        rows={1}
        className="transform-cell__rule-input"
        aria-label={`Rule for ${field.path}`}
        aria-describedby={pending || legacy ? hintId : undefined}
        aria-invalid={pending ? true : undefined}
        placeholder={meta.placeholder}
        maxLength={4000}
        value={text}
        title={text || undefined}
        onChange={(e) => {
          cancelled.current = false;
          setText(e.target.value);
          onTyping(e.target.value.trim() !== (value.rule ?? "").trim());
        }}
        onFocus={() => {
          cancelled.current = false;
        }}
        onBlur={(e) => {
          if (cancelled.current) {
            cancelled.current = false;
            return;
          }
          // Tabbing to Undo must not save the text Undo is about to drop.
          if (e.relatedTarget !== undoRef.current) commit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape") {
            cancelled.current = true;
            onTyping(false);
            setText(value.rule ?? "");
          }
        }}
      />
      {pending && (
        <span id={hintId} className="transform-cell__hint">
          Not saved: {pending}.{" "}
          <button
            ref={undoRef}
            type="button"
            className="btn btn--ghost btn--sm"
            // Keeps focus in the rule box, so its blur doesn't save the text Undo is meant to drop.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onTyping(false);
              setText(savedRule ?? "");
              onDiscard();
            }}
          >
            Undo
          </button>
        </span>
      )}
      {legacy && (
        <span id={hintId} className="transform-cell__hint">
          Saved before types existed: a direct mapping takes one source. Choose concat or expression and write the rule.
        </span>
      )}
    </div>
  );
}

interface NoteProps {
  field: HopField;
  note: string | null;
  openQuestion: boolean;
  readOnly: boolean;
  onChange: (patch: { note?: string | null; open_question?: boolean }) => void;
  onTyping: (typing: boolean) => void;
}

/**
 * US-405: the row's open-question flag and its note. The flag is a toggle button; the note is
 * saved on Enter or when it loses focus, like the rule.
 */
function NoteCell({ field, note, openQuestion, readOnly, onChange, onTyping }: NoteProps) {
  const [text, setText] = useState(note ?? "");
  const cancelled = useRef(false);
  // A saved or reverted note replaces what's in the box (as in TransformCell).
  const [shown, setShown] = useState(note);
  if (shown !== note) {
    setShown(note);
    setText(note ?? "");
  }

  if (readOnly) {
    return (
      <span className="note-cell">
        {openQuestion && (
          <span className="tag tag--question">
            <CircleHelp aria-hidden size={14} /> Open question
          </span>
        )}
        {note ? <span className="note-cell__text">{note}</span> : <span className="muted">None</span>}
      </span>
    );
  }

  const commit = () => {
    onTyping(false);
    if (text.trim() !== (note ?? "").trim()) onChange({ note: text.trim() || null });
  };
  return (
    <div className="note-cell">
      {openQuestion && (
        <span className="tag tag--question" title="Answer or close it in the Questions tab">
          <CircleHelp aria-hidden size={14} /> Open question
        </span>
      )}
      <input
        type="text"
        className="note-cell__input"
        aria-label={`Note for ${field.path}`}
        placeholder="Add a note"
        maxLength={4000}
        value={text}
        title={text || undefined}
        onChange={(e) => {
          cancelled.current = false;
          setText(e.target.value);
          onTyping(e.target.value.trim() !== (note ?? "").trim());
        }}
        onFocus={() => {
          cancelled.current = false;
        }}
        onBlur={() => {
          if (cancelled.current) cancelled.current = false;
          else commit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape") {
            cancelled.current = true;
            onTyping(false);
            setText(note ?? "");
          }
        }}
      />
    </div>
  );
}
