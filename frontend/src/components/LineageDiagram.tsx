import { ChevronDown, ChevronRight, Fullscreen, Layers as LayersIcon, Maximize2, Minus, Plus, RotateCcw, Search, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent as ReactKeyboardEvent, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { useLocation, useSearchParams } from "react-router";
import { api, errorText } from "../api/client";
import type { CatalogueField, LineageDataset, LineageFieldRef, LineageHop, LineageHopEdge, LineageSteps } from "../api/types";
import { DatasetKindBadge } from "../pages/SystemDetailPage";
import { LineageMiniMap } from "./LineageMiniMap";
import { LineagePanel, type Picked } from "./LineagePanel";
import { SensitiveBadge } from "./SensitiveBadge";
import { useMovedCards } from "./useMovedCards";
import { useZoom } from "./useZoom";

const FIRST_COLUMNS = 15;
/** US-2305: a column that was searched for is shown at least this large. */
const READABLE = 0.75;

type Column = Pick<CatalogueField, "id" | "path" | "sensitive" | "missing_in_source">;

interface Card {
  dataset: LineageDataset;
  columns: LineageFieldRef[];
}

/** How many steps each dataset is away from the starts: the longest way there, loops left out. */
function distances(startIds: string[], links: [from: string, to: string][]): Map<string, number> {
  const next = new Map<string, Set<string>>();
  for (const [from, to] of links) next.set(from, (next.get(from) ?? new Set()).add(to));
  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    seen.add(id);
    for (const to of next.get(id) ?? []) if (!seen.has(to)) visit(to);
    order.unshift(id);
  };
  for (const id of startIds) if (!seen.has(id)) visit(id);

  // In this order, so that connected datasets stay close to each other in the picture.
  const distance = new Map(order.map((id) => [id, 0]));
  order.forEach((id, i) => {
    for (const to of next.get(id) ?? []) {
      // A link to an earlier dataset closes a loop.
      if (order.indexOf(to) > i) distance.set(to, Math.max(distance.get(to)!, distance.get(id)! + 1));
    }
  });
  return distance;
}

/** One card per dataset, in ranks from the furthest source (left) to the furthest target (right). */
function layOut(startId: string | undefined, data: LineageSteps): Card[][] {
  const cards = new Map<string, Card>(data.datasets.map((dataset) => [dataset.id, { dataset, columns: [] }]));
  const columnIds = new Set<string>();
  for (const e of [...data.upstream, ...data.downstream]) {
    for (const field of [e.source_field, e.target_field]) {
      if (columnIds.has(field.id)) continue;
      columnIds.add(field.id);
      cards.get(field.dataset_id)!.columns.push(field);
    }
  }
  for (const card of cards.values()) card.columns.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));

  let rankOf: Map<string, number>;
  if (!startId) {
    // Datasets that nothing feeds come first. The rest is only reached here when it is one loop.
    const targets = new Set(data.hops.map((h) => h.target_dataset_id));
    const ids = [...cards.keys()];
    const starts = [...ids.filter((id) => !targets.has(id)), ...ids];
    rankOf = distances(starts, data.hops.map((h) => [h.source_dataset_id, h.target_dataset_id]));
  } else {
    const ids = (e: LineageHopEdge): [string, string] => [e.source_field.dataset_id, e.target_field.dataset_id];
    rankOf = distances([startId], data.downstream.map(ids));
    // A dataset on both sides (a loop) stays with the sources.
    for (const [id, steps] of distances([startId], data.upstream.map((e) => [ids(e)[1], ids(e)[0]]))) rankOf.set(id, -steps);
  }
  const ranks = new Map<number, Card[]>();
  for (const [id, rank] of rankOf) ranks.set(rank, [...(ranks.get(rank) ?? []), cards.get(id)!]);
  return [...ranks].sort(([a], [b]) => a - b).map(([, list]) => list);
}

/** US-2308: the details that can be switched on and off. */
export interface Layers {
  /** Unset: open for one dataset or column, closed for whole flows. */
  columns?: boolean;
  otherFlows: boolean;
  types: boolean;
  progress: boolean;
  sensitive: boolean;
  miniMap: boolean;
  /** US-2313: whether the overview shows. Unset: on wide screens. */
  overview?: boolean;
}

const DEFAULT_LAYERS: Layers = { otherFlows: true, types: true, progress: true, sensitive: false, miniMap: true };

type LineEnd = Pick<LineageFieldRef, "id" | "path" | "dataset_id"> & { sensitive?: boolean };

/** All mappings from one column to another, or (US-2307) all hops from one dataset to another. */
export interface Line {
  id: string;
  source: LineEnd;
  target: LineEnd;
  flowIds: Set<string>;
  /** By mapping id: the same step can be both upstream and downstream. */
  mappings: Map<string, LineageHopEdge>;
  hops: LineageHop[];
  isCycle: boolean;
}

function linesOf(data: LineageSteps): Line[] {
  const lines = new Map<string, Line>();
  for (const e of [...data.upstream, ...data.downstream]) {
    const id = `${e.source_field.id}:${e.target_field.id}`;
    const line = lines.get(id) ?? { id, source: e.source_field, target: e.target_field, flowIds: new Set(), mappings: new Map(), hops: [], isCycle: false };
    lines.set(id, line);
    line.flowIds.add(e.flow.id);
    line.mappings.set(e.mapping_id, e);
    line.isCycle ||= e.is_cycle;
  }
  return [...lines.values()];
}

const headId = (datasetId: string) => `head:${datasetId}`;
const footId = (datasetId: string) => `foot:${datasetId}`;

/** US-2307: lines between the card headers, for datasets whose columns are closed or not mapped. */
function hopLinesOf(hops: LineageHop[]): Line[] {
  const lines = new Map<string, Line>();
  const end = (id: string) => ({ id: headId(id), path: "", dataset_id: id });
  for (const hop of hops) {
    const { source_dataset_id: from, target_dataset_id: to } = hop;
    if (from === to) continue; // nothing to draw between a header and itself
    const id = `${from}:${to}`;
    const line: Line = lines.get(id) ?? { id, source: end(from), target: end(to), flowIds: new Set(), mappings: new Map(), hops: [], isCycle: false };
    lines.set(id, line);
    line.flowIds.add(hop.flow.id);
    line.hops.push(hop);
  }
  return [...lines.values()];
}

/** The columns, lines and steps upstream and downstream of a column. */
function pathOf(columnId: string, lines: Line[]) {
  const columnIds = new Set([columnId]);
  const lineIds = new Set<string>();
  const steps = { upstream: [] as LineageHopEdge[], downstream: [] as LineageHopEdge[] };
  for (const [side, near, far] of [["upstream", "target", "source"], ["downstream", "source", "target"]] as const) {
    const byNear = new Map<string, Line[]>();
    for (const l of lines) byNear.set(l[near].id, [...(byNear.get(l[near].id) ?? []), l]);
    const reached = new Map([[columnId, 0]]);
    // A Map also walks the ids that are added on the way.
    for (const [id, hops] of reached) {
      for (const l of byNear.get(id) ?? []) {
        for (const e of l.mappings.values()) steps[side].push({ ...e, hop: hops + 1 });
        lineIds.add(l.id).add(hopLineId(l));
        columnIds.add(l[far].id);
        if (!reached.has(l[far].id)) reached.set(l[far].id, hops + 1);
      }
    }
  }
  return { columnIds, lineIds, steps };
}

type Path = ReturnType<typeof pathOf> | null;

/** The hop line that the lines between the columns of two datasets take the place of. */
const hopLineId = (l: Line) => `${l.source.dataset_id}:${l.target.dataset_id}`;

interface Curve {
  line: Line;
  d: string;
  midX: number;
  midY: number;
}

/** Where each line runs, measured from the rows on screen; a hidden column's line ends at "Show N more", or at the header when the columns are closed. */
function curvesOf(plane: HTMLElement, lines: Line[]): Curve[] {
  const origin = plane.getBoundingClientRect();
  const zoom = Number(plane.style.zoom);
  const rows = new Map<string, DOMRect>();
  for (const el of plane.querySelectorAll<HTMLElement>("[data-line-end]")) rows.set(el.dataset.lineEnd!, el.getBoundingClientRect());
  const rowOf = (end: LineEnd) => rows.get(end.id) ?? rows.get(footId(end.dataset_id)) ?? rows.get(headId(end.dataset_id))!;
  return lines.map((line) => {
    const [from, to] = [rowOf(line.source), rowOf(line.target)];
    // Mostly left to right. A line back leaves on the left; one within a rank bends around on the right.
    const forward = to.left >= from.right;
    const back = to.right <= from.left;
    const x1 = ((back ? from.left : from.right) - origin.left) / zoom;
    const y1 = (from.top + from.height / 2 - origin.top) / zoom;
    const x2 = ((forward ? to.left : to.right) - origin.left) / zoom + (forward ? -2 : 2);
    const y2 = (to.top + to.height / 2 - origin.top) / zoom;
    const bend = Math.max(48, Math.abs(x2 - x1) * 0.45);
    const bend1 = x1 + (back ? -bend : bend);
    const bend2 = x2 + (forward ? -bend : bend);
    const d = `M${x1},${y1} C${bend1},${y1} ${bend2},${y2} ${x2},${y2}`;
    // Two hops there and back would have their labels in one place.
    const midY = (y1 + y2) / 2 + (back && line.hops.length > 0 ? 40 : 0);
    return { line, d, midX: (x1 + 3 * bend1 + 3 * bend2 + x2) / 8, midY };
  });
}

function DatasetCard({
  card,
  isStart,
  isOpen,
  isPicked,
  onToggle,
  onPick,
  selectedId,
  path,
  onSelect,
  handle,
}: {
  card: Card;
  isStart: boolean;
  isOpen: boolean;
  isPicked: boolean;
  onToggle: () => void;
  onPick: () => void;
  selectedId: string | null;
  path: Path;
  onSelect: (columnId: string) => void;
  handle: ReturnType<typeof useMovedCards>["handle"];
}) {
  const { dataset, columns } = card;
  const [showMore, setShowMore] = useState(false);
  // A shared link or a search may point at a column further down.
  if (!showMore && columns.slice(FIRST_COLUMNS).some((c) => c.id === selectedId)) setShowMore(true);
  const [unmapped, setUnmapped] = useState<Column[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLElement>(null);
  const titleId = `lineage-card-${dataset.id}`;

  // Picked in the side panel, the card may be out of view.
  useEffect(() => {
    if (isPicked) ref.current!.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [isPicked]);

  const toggleAll = async () => {
    if (unmapped) return setUnmapped(null);
    try {
      const all = await api<CatalogueField[]>(`/datasets/${dataset.id}/fields`);
      const used = new Set(columns.map((c) => c.id));
      const parents = new Set(all.map((f) => f.parent_field_id));
      setUnmapped(all.filter((f) => !used.has(f.id) && !parents.has(f.id)));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  };

  const count = columns.length === 0 ? "None mapped" : `${columns.length} ${columns.length === 1 ? "column" : "columns"}`;
  const cut = !showMore && !unmapped && columns.length > FIRST_COLUMNS;
  const label = (c: Column) => (
    <>
      <code title={c.path}>{c.path}</code>
      {c.sensitive && <SensitiveBadge compact />}
      {c.missing_in_source && <span className="tag tag--warn">Missing in source</span>}
    </>
  );

  return (
    <article ref={ref} className="lin-node" data-id={dataset.id} data-start={isStart || undefined} data-picked={isPicked || undefined} aria-labelledby={titleId}>
      <header className="lin-node__head" data-line-end={headId(dataset.id)} {...handle}>
        <h2 id={titleId} className="lin-node__title">
          <button type="button" className="lin-node__pick" aria-pressed={isPicked} title={dataset.name} onClick={onPick}>
            {dataset.name}
          </button>
          {isStart && <span className="tag">Start</span>}
          {dataset.flows.length > 1 && <span className="tag">Shared ({dataset.flows.length} flows)</span>}
        </h2>
        <span className="lin-node__sub">{dataset.system_name}</span>
        <span className="lin-node__sub">
          <DatasetKindBadge kind={dataset.kind} />
          <button
            type="button"
            className="btn btn--ghost btn--sm lin-node__toggle"
            aria-expanded={isOpen}
            aria-label={`${count} of ${dataset.name}`}
            onClick={onToggle}
          >
            {count} {isOpen ? <ChevronDown aria-hidden size={14} /> : <ChevronRight aria-hidden size={14} />}
          </button>
        </span>
        {dataset.has_more && <span className="lin-node__more">More lineage beyond this depth</span>}
      </header>
      {isOpen && (
        <>
          <ul aria-label={`Columns of ${dataset.name}`}>
            {(cut ? columns.slice(0, FIRST_COLUMNS) : columns).map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className="lin-col"
                  data-line-end={c.id}
                  data-path={path ? (path.columnIds.has(c.id) ? "on" : "off") : undefined}
                  aria-pressed={c.id === selectedId}
                  onClick={() => onSelect(c.id)}
                >
                  {label(c)}
                  {path?.columnIds.has(c.id) && <span className="sr-only">on the highlighted path</span>}
                </button>
              </li>
            ))}
            {unmapped?.map((c) => (
              <li key={c.id} className="lin-col muted">
                {label(c)}
                <span className="sr-only">not in this lineage</span>
              </li>
            ))}
          </ul>
          {error && (
            <p className="alert alert--error" role="alert">
              {error}
            </p>
          )}
          <div className="lin-node__foot" data-line-end={footId(dataset.id)}>
            {cut && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setShowMore(true)}>
                Show {columns.length - FIRST_COLUMNS} more
              </button>
            )}
            <button type="button" className="btn btn--ghost btn--sm" onClick={toggleAll} aria-pressed={unmapped !== null}>
              Show all columns
            </button>
          </div>
        </>
      )}
    </article>
  );
}

/**
 * One line per column pair (US-2303). US-2306: each line is a button; while a path is highlighted, the
 * Tab key only stops at its lines. For screen readers, the Table view says the same in words.
 */
function Lines({
  curves,
  datasets,
  path,
  flowId,
  layers,
  sensitiveIds,
  onOpen,
}: {
  curves: Curve[];
  datasets: LineageDataset[];
  path: Path;
  flowId?: string;
  layers: Layers;
  sensitiveIds: Set<string>;
  onOpen: (line: Line) => void;
}) {
  const state = (l: Line) => (path ? (path.lineIds.has(l.id) ? "on" : "off") : undefined);
  const isSensitive = (l: Line) => layers.sensitive && sensitiveIds.has(l.id);
  // Between open columns, a hop has only its label.
  const joined = new Set(curves.filter(({ line }) => line.hops.length === 0).map(({ line }) => hopLineId(line)));
  const open = (line: Line) => (e: SyntheticEvent) => {
    e.stopPropagation(); // a click on the background clears the highlight
    onOpen(line);
  };
  const names = new Map(datasets.map((d) => [d.id, d.name]));
  const nameOf = (end: LineEnd) => [names.get(end.dataset_id), end.path].filter(Boolean).join(" › ");
  const nameOfLine = (l: Line) => `${l.hops.length > 0 ? "Hop" : "Mapping"} from ${nameOf(l.source)} to ${nameOf(l.target)}`;
  const button = (line: Line) => ({
    role: "button",
    tabIndex: state(line) === "off" ? -1 : 0,
    onClick: open(line),
    onKeyDown: (e: ReactKeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault(); // Space scrolls
      onOpen(line);
    },
  });
  const marker = (l: Line) => (isSensitive(l) ? "lin-arrow-sensitive" : state(l) === "on" ? "lin-arrow-on" : "lin-arrow");
  return (
    <div className="lin-lines">
      <svg className="lin-wires">
        <defs>
          {["lin-arrow", "lin-arrow-on", "lin-arrow-sensitive"].map((id) => (
            <marker key={id} id={id} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M0,1 L9,5 L0,9 z" />
            </marker>
          ))}
        </defs>
        {curves.filter(({ line }) => !joined.has(line.id)).map(({ line, d }) => (
          <g key={line.id} className="lin-wire" aria-label={nameOfLine(line)} {...button(line)}>
            <path d={d} className="lin-line__hit" />
            <path
              d={d}
              className="lin-line"
              data-line={line.id}
              data-path={state(line)}
              data-cycle={line.isCycle || undefined}
              data-outside={(flowId && !line.flowIds.has(flowId)) || undefined}
              data-sensitive={isSensitive(line) || undefined}
              markerEnd={`url(#${marker(line)})`}
            />
          </g>
        ))}
      </svg>
      {curves.map(({ line, midX, midY }) => {
        const types = [...new Set([...line.mappings.values()].map((e) => e.transform_type))].filter((t) => layers.types && t !== "direct");
        const text = [line.isCycle && "Cycle", line.mappings.size > 1 && `${line.mappings.size} mappings`, ...types, isSensitive(line) && "Sensitive"]
          .filter(Boolean)
          .join(", ");
        const hops = layers.progress ? line.hops : [];
        return (
          (text || hops.length > 0) && (
            <span
              key={line.id}
              className="lin-line__label"
              data-hop={line.hops.length > 0 ? line.id : undefined}
              data-path={state(line)}
              data-cycle={line.isCycle || undefined}
              data-sensitive={isSensitive(line) || undefined}
              style={{ left: midX, top: midY }}
              {...(joined.has(line.id) ? button(line) : { "aria-hidden": true, onClick: open(line) })}
            >
              {joined.has(line.id) && <span className="sr-only">{nameOfLine(line)} </span>}
              {hops.map((h) => (
                <span key={`${h.source_node.id}:${h.target_node.id}`} title={h.flow.name}>
                  {h.flow.name} <b>{`${h.mapped + h.not_needed}/${h.total}`}</b>
                </span>
              ))}
              {text}
            </span>
          )
        );
      })}
    </div>
  );
}

function LayersMenu({
  layers,
  flowId,
  columnsShown,
  onColumns,
  onChange,
}: {
  layers: Layers;
  flowId?: string;
  columnsShown: boolean;
  onColumns: () => void;
  onChange: (l: Layers) => void;
}) {
  const items: [Exclude<keyof Layers, "columns" | "overview">, string][] = [
    ...(flowId ? [["otherFlows", "Links of other flows"] as ["otherFlows", string]] : []),
    ["types", "Transformation types"],
    ["progress", "Flow names and progress"],
    ["sensitive", "Highlight sensitive (PII)"],
    ["miniMap", "Mini-map"],
  ];
  return (
    <details
      className="lin-layers"
      // It lies over the diagram, so it closes when the focus or a click goes elsewhere.
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !e.currentTarget.open) return;
        e.preventDefault(); // keeps the highlighted path
        e.currentTarget.open = false;
        e.currentTarget.querySelector("summary")!.focus();
      }}
    >
      <summary className="btn btn--secondary btn--sm">
        <LayersIcon aria-hidden size={15} />
        Layers
      </summary>
      {/* Can take the focus, so that a click between the boxes isn't one elsewhere. */}
      <div role="group" aria-label="Layers" tabIndex={-1}>
        <label>
          <input type="checkbox" checked={columnsShown} onChange={onColumns} />
          Columns and schema mappings
        </label>
        {items.map(([key, text]) => (
          <label key={key}>
            <input type="checkbox" checked={layers[key]} onChange={(e) => onChange({ ...layers, [key]: e.target.checked })} />
            {text}
          </label>
        ))}
      </div>
    </details>
  );
}

function ZoomButton({ icon: Icon, label, ...button }: { icon: LucideIcon; label: string } & ComponentProps<"button">) {
  return (
    <button type="button" className="btn btn--ghost btn--icon btn--sm" aria-label={label} title={label} {...button}>
      <Icon aria-hidden size={15} />
    </button>
  );
}

/** US-2305: matches system, dataset and column names. The browser brings the list and its keys. */
function FindColumn({ cards, onFind }: { cards: Card[]; onFind: (columnId: string) => void }) {
  const ids = useMemo(
    () => new Map(cards.flatMap(({ dataset: d, columns }) => columns.map((c) => [`${d.name} › ${c.path} (${d.system_name})`, c.id]))),
    [cards],
  );
  return (
    <div className="lin-toolbar__search">
      <Search aria-hidden size={15} />
      <input
        type="search"
        list="lineage-columns"
        aria-label="Search dataset or column"
        placeholder="Search dataset or column…"
        autoComplete="off"
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !e.currentTarget.value) return;
          e.preventDefault(); // keeps the highlighted path
          e.currentTarget.value = "";
        }}
        onChange={(e) => {
          const id = ids.get(e.target.value);
          if (!id) return;
          e.target.value = "";
          onFind(id);
        }}
      />
      <datalist id="lineage-columns">
        {[...ids.keys()].map((text) => (
          <option key={text} value={text} />
        ))}
      </datalist>
    </div>
  );
}

/**
 * US-2302: the datasets of a lineage as cards, sources to the left of the start and targets to the
 * right. US-2303: lines join the columns, and a click on a column highlights its path. US-2304: a
 * click on a line shows its mappings. US-2307: without a start, it shows whole flows with the cards
 * closed; with `flowId`, the hops of other flows are dashed. US-2309: the panel beside it explains
 * whatever is clicked. US-2308: hops carry their flow and progress, and `layers` says what shows.
 * US-2305: it opens fitted, zooms, and finds a column by name. US-2311: its cards can be moved.
 */
export function LineageDiagram({
  startId,
  flowId,
  data,
  layers = DEFAULT_LAYERS,
  onLayers,
  tools,
  full,
  onFull,
}: {
  startId?: string;
  flowId?: string;
  data: LineageSteps;
  layers?: Layers;
  onLayers: (layers: Layers) => void;
  /** BUG-229: where the page has room for the search, Columns and Layers. */
  tools: HTMLElement | null;
  full: boolean;
  onFull: (full: boolean) => void;
}) {
  const ranks = useMemo(() => layOut(startId, data), [startId, data]);
  const cards = useMemo(() => ranks.flat(), [ranks]);
  const lines = useMemo(() => linesOf(data), [data]);
  const viewportRef = useRef<HTMLDivElement>(null);
  const planeRef = useRef<HTMLDivElement>(null);
  const { pathname, state } = useLocation();
  const [params, setParams] = useSearchParams();
  const scope = params.get("flow") ?? params.get("project") ?? "";
  const { handle, placeCards, makeRoom, putBack } = useMovedCards(planeRef, `dmg.lineage:${pathname}:${scope}`);
  const { zoom, zoomTo, fit } = useZoom(viewportRef, planeRef);
  const found = useRef<string | null>(null);
  const [curves, setCurves] = useState<Curve[]>([]);
  const [picked, setPicked] = useState<Picked | null>(null);
  const pickedFrom = useRef<Element | null>(null);

  const hopLines = useMemo(() => hopLinesOf(data.hops), [data]);

  const columnParam = params.get("column");
  const selectedId = lines.some((l) => l.source.id === columnParam || l.target.id === columnParam) ? columnParam : null;
  const path = useMemo(() => (selectedId ? pathOf(selectedId, lines) : null), [selectedId, lines]);
  const datasetsOn = (columnPath: Path) =>
    cards.flatMap((c) => (c.columns.some((f) => columnPath?.columnIds.has(f.id)) ? [c.dataset.id] : []));
  const columnsOpen = layers.columns ?? Boolean(startId);
  const allIds = data.datasets.map((d) => d.id);
  const startOpen = () => new Set(columnsOpen ? allIds : datasetsOn(path));
  const [openIds, setOpenIds] = useState(startOpen);
  const toggle = (id: string) =>
    setOpenIds((was) => {
      const now = new Set(was);
      if (!now.delete(id)) now.add(id);
      return now;
    });
  /** The Columns button and its box in the Layers menu: on whenever a card shows its columns. */
  const columnsShown = openIds.size > 0;
  const toggleColumns = () => {
    onLayers({ ...layers, columns: !columnsShown });
    setOpenIds(new Set(columnsShown ? [] : allIds));
  };
  const drawn = useMemo(() => {
    const columnLines = lines.filter((l) => openIds.has(l.source.dataset_id) || openIds.has(l.target.dataset_id));
    return [...columnLines, ...hopLines].filter((l) => !flowId || layers.otherFlows || l.flowIds.has(flowId));
  }, [lines, hopLines, openIds, flowId, layers.otherFlows]);
  const sensitiveIds = useMemo(
    () => new Set(lines.filter((l) => l.source.sensitive || l.target.sensitive).flatMap((l) => [l.id, hopLineId(l)])),
    [lines],
  );

  const select = useCallback(
    (id: string | null) =>
      setParams(
        (prev) => {
          if (id) prev.set("column", id);
          else prev.delete("column");
          return prev;
        },
        { replace: true, state },
      ),
    [setParams, state],
  );

  // Every change that moves a row also changes the height of a card, or the user moved it.
  useEffect(() => {
    const plane = planeRef.current!;
    const observer = new ResizeObserver(() => {
      placeCards();
      setCurves(curvesOf(plane, drawn));
    });
    for (const card of plane.querySelectorAll("article")) observer.observe(card);
    return () => observer.disconnect();
  }, [drawn, ranks, placeCards]);

  const [isWide] = useState(() => window.matchMedia("(min-width: 1121px)").matches);
  const overview = layers.overview ?? isWide;
  const folded = !overview && !picked && !path;

  const pick = (next: Picked) => {
    pickedFrom.current = document.activeElement;
    setPicked(next);
  };
  const openColumn = (id: string) => {
    setPicked(null);
    select(id);
    setOpenIds((was) => new Set([...was, ...datasetsOn(pathOf(id, lines))]));
  };
  const pickColumn = (id: string) => {
    if (id !== selectedId || picked) return openColumn(id);
    select(null);
  };
  const findColumn = (id: string) => {
    found.current = id;
    openColumn(id);
  };
  // Only now the card of the found column is open.
  useEffect(() => {
    if (!found.current || found.current !== selectedId) return;
    found.current = null;
    zoomTo(Math.max(zoom, READABLE));
    planeRef.current!.querySelector(`[data-line-end="${selectedId}"]`)!.scrollIntoView({ block: "nearest", inline: "center" });
  }, [selectedId, openIds, zoom, zoomTo]);
  /** First what was picked last, then the highlighted path under it. */
  const clear = useCallback(() => {
    if (!picked) return select(null);
    setPicked(null);
    (pickedFrom.current as HTMLElement).focus();
  }, [picked, select]);

  useEffect(() => {
    if (!selectedId && !picked) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault(); // leaves the full screen open
      clear();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selectedId, picked, clear]);

  return (
    <div className="lin-layout" data-folded={folded || undefined}>
      <div className="lin-canvas">
        {tools &&
          createPortal(
            <>
              <FindColumn cards={cards} onFind={findColumn} />
              <div className="lin-toolbar__buttons">
                <button type="button" className="btn btn--secondary btn--sm" aria-pressed={columnsShown} onClick={toggleColumns}>
                  Columns
                </button>
                <LayersMenu layers={layers} flowId={flowId} columnsShown={columnsShown} onColumns={toggleColumns} onChange={onLayers} />
              </div>
            </>,
            tools,
          )}
        <div
          ref={viewportRef}
          className="lin-viewport"
          role="region"
          aria-label="Lineage diagram"
          tabIndex={0}
          onClick={(e) => {
            if ((selectedId || picked) && !(e.target as Element).closest("article")) clear();
          }}
        >
          <div className="lin-plane" ref={planeRef}>
            {ranks.map((rank) => (
              <div key={rank[0]!.dataset.id} className="lin-rank">
                {rank.map((card) => (
                  <DatasetCard
                    key={card.dataset.id}
                    card={card}
                    isStart={card.dataset.id === startId}
                    isOpen={openIds.has(card.dataset.id)}
                    isPicked={picked?.datasetId === card.dataset.id}
                    onToggle={() => toggle(card.dataset.id)}
                    onPick={() => pick({ datasetId: card.dataset.id })}
                    selectedId={selectedId}
                    path={path}
                    onSelect={pickColumn}
                    handle={handle}
                  />
                ))}
              </div>
            ))}
            <Lines
              curves={curves}
              datasets={data.datasets}
              path={path}
              flowId={flowId}
              layers={layers}
              sensitiveIds={sensitiveIds}
              onOpen={(line) => pick(line.hops.length > 0 ? { hops: line.hops } : { line })}
            />
          </div>
        </div>
        <div className="lin-zoom" role="group" aria-label="Zoom">
          <ZoomButton icon={Minus} label="Zoom out" onClick={() => zoomTo(zoom / 1.2)} />
          <output className="num">{Math.round(zoom * 100)}%</output>
          <ZoomButton icon={Plus} label="Zoom in" onClick={() => zoomTo(zoom * 1.2)} />
          <ZoomButton
            icon={Maximize2}
            label="Fit to screen"
            onClick={() => {
              makeRoom();
              fit();
            }}
          />
          <ZoomButton
            icon={RotateCcw}
            label="Reset layout"
            onClick={() => {
              putBack();
              setOpenIds(startOpen());
              requestAnimationFrame(fit); // once the cards have their new size
            }}
          />
          <ZoomButton icon={Fullscreen} label="Full screen" data-full-screen aria-pressed={full} onClick={() => onFull(!full)} />
        </div>
        {layers.miniMap && <LineageMiniMap viewportRef={viewportRef} planeRef={planeRef} zoom={zoom} drawn={curves} />}
      </div>
      <LineagePanel
        data={data}
        picked={picked}
        column={selectedId && path ? { id: selectedId, ...path.steps } : null}
        columnsOf={(id) => cards.find((c) => c.dataset.id === id)!.columns}
        hasOtherFlows={Boolean(flowId)}
        onPick={pick}
        onPickColumn={pickColumn}
        folded={folded}
        onFold={(fold) => onLayers({ ...layers, overview: !fold })}
        onClear={() => {
          clear();
          if (!picked && !overview) viewportRef.current!.focus(); // the panel folds, with its heading
        }}
      />
    </div>
  );
}
