import { ChevronDown, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { api, errorText } from "../api/client";
import type { CatalogueField, LineageFieldRef, LineageGraph, LineageHopEdge, LineageSteps } from "../api/types";
import { DatasetKindBadge } from "../pages/SystemDetailPage";
import { datasetUrl } from "../routes";
import { Dialog } from "./Dialog";
import { LineageLineDetails } from "./LineageLineDetails";
import { SensitiveBadge } from "./SensitiveBadge";

const FIRST_COLUMNS = 15;

type Column = Pick<CatalogueField, "id" | "path" | "sensitive" | "missing_in_source">;

interface Card {
  dataset: Pick<LineageFieldRef, "dataset_id" | "dataset_name" | "dataset_kind" | "system_name">;
  /** US-2307: how many flows use the dataset, when the page shows whole flows. */
  flowCount?: number;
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
function layOut(startId: string | undefined, data: LineageSteps | LineageGraph): Card[][] {
  const cards = new Map<string, Card>();
  if ("hops" in data) {
    for (const d of data.datasets) {
      const dataset = { dataset_id: d.id, dataset_name: d.name, dataset_kind: d.kind, system_name: d.system_name };
      cards.set(d.id, { dataset, flowCount: d.flow_count, columns: [] });
    }
  }
  const columnIds = new Set<string>();
  for (const e of [...data.upstream, ...data.downstream]) {
    for (const field of [e.source_field, e.target_field]) {
      if (columnIds.has(field.id)) continue;
      columnIds.add(field.id);
      const card = cards.get(field.dataset_id) ?? { dataset: field, columns: [] };
      cards.set(field.dataset_id, card);
      card.columns.push(field);
    }
  }
  for (const card of cards.values()) card.columns.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));

  let rankOf: Map<string, number>;
  if ("hops" in data) {
    // Datasets that nothing feeds come first. The rest is only reached here when it is one loop.
    const targets = new Set(data.hops.map((h) => h.target_dataset_id));
    const ids = [...cards.keys()];
    const starts = [...ids.filter((id) => !targets.has(id)), ...ids];
    rankOf = distances(starts, data.hops.map((h) => [h.source_dataset_id, h.target_dataset_id]));
  } else {
    const ids = (e: LineageHopEdge): [string, string] => [e.source_field.dataset_id, e.target_field.dataset_id];
    rankOf = distances([startId!], data.downstream.map(ids));
    // A dataset on both sides (a loop) stays with the sources.
    for (const [id, steps] of distances([startId!], data.upstream.map((e) => [ids(e)[1], ids(e)[0]]))) rankOf.set(id, -steps);
  }
  const ranks = new Map<number, Card[]>();
  for (const [id, rank] of rankOf) ranks.set(rank, [...(ranks.get(rank) ?? []), cards.get(id)!]);
  return [...ranks].sort(([a], [b]) => a - b).map(([, list]) => list);
}

type LineEnd = Pick<LineageFieldRef, "id" | "path" | "dataset_id">;

/** All mappings from one column to another, or (US-2307) all hops from one dataset to another. */
interface Line {
  id: string;
  source: LineEnd;
  target: LineEnd;
  flowIds: Set<string>;
  /** By mapping id: the same step can be both upstream and downstream. */
  mappings: Map<string, LineageHopEdge>;
  isCycle: boolean;
}

function linesOf(data: LineageSteps): Line[] {
  const lines = new Map<string, Line>();
  for (const e of [...data.upstream, ...data.downstream]) {
    const id = `${e.source_field.id}:${e.target_field.id}`;
    const line = lines.get(id) ?? { id, source: e.source_field, target: e.target_field, flowIds: new Set(), mappings: new Map(), isCycle: false };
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
function hopLinesOf(graph: LineageGraph): Line[] {
  const lines = new Map<string, Line>();
  const end = (id: string) => ({ id: headId(id), path: "", dataset_id: id });
  for (const { flow, source_dataset_id: from, target_dataset_id: to } of graph.hops) {
    if (from === to) continue; // nothing to draw between a header and itself
    const id = `${from}:${to}`;
    const line = lines.get(id) ?? { id, source: end(from), target: end(to), flowIds: new Set(), mappings: new Map(), isCycle: false };
    lines.set(id, line);
    line.flowIds.add(flow.id);
  }
  return [...lines.values()];
}

/** The columns and lines upstream and downstream of a column. */
function pathOf(columnId: string, lines: Line[]) {
  const columnIds = new Set([columnId]);
  const lineIds = new Set<string>();
  for (const [near, far] of [["target", "source"], ["source", "target"]] as const) {
    const byNear = new Map<string, Line[]>();
    for (const l of lines) byNear.set(l[near].id, [...(byNear.get(l[near].id) ?? []), l]);
    const reached = new Set([columnId]);
    // A Set also walks the ids that are added on the way.
    for (const id of reached) {
      for (const l of byNear.get(id) ?? []) {
        lineIds.add(l.id);
        columnIds.add(l[far].id);
        reached.add(l[far].id);
      }
    }
  }
  return { columnIds, lineIds };
}

type Path = ReturnType<typeof pathOf> | null;

interface Curve {
  line: Line;
  d: string;
  midX: number;
  midY: number;
}

/** Where each line runs, measured from the rows on screen; a hidden column's line ends at "Show N more", or at the header when the columns are closed. */
function curvesOf(plane: HTMLElement, lines: Line[]): Curve[] {
  const origin = plane.getBoundingClientRect();
  const rows = new Map<string, DOMRect>();
  for (const el of plane.querySelectorAll<HTMLElement>("[data-line-end]")) rows.set(el.dataset.lineEnd!, el.getBoundingClientRect());
  const rowOf = (end: LineEnd) => rows.get(end.id) ?? rows.get(footId(end.dataset_id)) ?? rows.get(headId(end.dataset_id))!;
  return lines.map((line) => {
    const [from, to] = [rowOf(line.source), rowOf(line.target)];
    // Mostly left to right. A line back leaves on the left; one within a rank bends around on the right.
    const forward = to.left >= from.right;
    const back = to.right <= from.left;
    const x1 = (back ? from.left : from.right) - origin.left;
    const y1 = from.top + from.height / 2 - origin.top;
    const x2 = (forward ? to.left - 2 : to.right + 2) - origin.left;
    const y2 = to.top + to.height / 2 - origin.top;
    const bend = Math.max(48, Math.abs(x2 - x1) * 0.45);
    const bend1 = x1 + (back ? -bend : bend);
    const bend2 = x2 + (forward ? -bend : bend);
    const d = `M${x1},${y1} C${bend1},${y1} ${bend2},${y2} ${x2},${y2}`;
    return { line, d, midX: (x1 + 3 * bend1 + 3 * bend2 + x2) / 8, midY: (y1 + y2) / 2 };
  });
}

function DatasetCard({
  card,
  isStart,
  isOpen,
  onToggle,
  selectedId,
  path,
  onSelect,
}: {
  card: Card;
  isStart: boolean;
  isOpen: boolean;
  onToggle: () => void;
  selectedId: string | null;
  path: Path;
  onSelect: (columnId: string) => void;
}) {
  const { dataset, columns } = card;
  // A shared link may point at a column further down.
  const [showMore, setShowMore] = useState(() => columns.slice(FIRST_COLUMNS).some((c) => c.id === selectedId));
  const [unmapped, setUnmapped] = useState<Column[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLElement>(null);
  const titleId = `lineage-card-${dataset.dataset_id}`;

  useEffect(() => {
    if (isStart) ref.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [isStart]);

  const toggleAll = async () => {
    if (unmapped) return setUnmapped(null);
    try {
      const all = await api<CatalogueField[]>(`/datasets/${dataset.dataset_id}/fields`);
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
    <article ref={ref} className="lin-node" data-start={isStart || undefined} aria-labelledby={titleId}>
      <header className="lin-node__head" data-line-end={headId(dataset.dataset_id)}>
        <h2 id={titleId} className="lin-node__title">
          <Link to={datasetUrl(dataset.dataset_id)} title={dataset.dataset_name}>
            {dataset.dataset_name}
          </Link>
          {isStart && <span className="tag">Start</span>}
          {card.flowCount! > 1 && <span className="tag">Shared ({card.flowCount} flows)</span>}
        </h2>
        <span className="lin-node__sub">{dataset.system_name}</span>
        <span className="lin-node__sub">
          <DatasetKindBadge kind={dataset.dataset_kind} />
          <button
            type="button"
            className="btn btn--ghost btn--sm lin-node__toggle"
            aria-expanded={isOpen}
            aria-label={`${count} of ${dataset.dataset_name}`}
            onClick={onToggle}
          >
            {count} {isOpen ? <ChevronDown aria-hidden size={14} /> : <ChevronRight aria-hidden size={14} />}
          </button>
        </span>
      </header>
      {isOpen && (
        <>
          <ul aria-label={`Columns of ${dataset.dataset_name}`}>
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
          <div className="lin-node__foot" data-line-end={footId(dataset.dataset_id)}>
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

/** One line per column pair (US-2303). For screen readers, the Table view says the same in words. */
function Lines({ curves, path, flowId, onOpen }: { curves: Curve[]; path: Path; flowId?: string; onOpen: (line: Line) => void }) {
  const state = (l: Line) => (path ? (path.lineIds.has(l.id) ? "on" : "off") : undefined);
  return (
    <div aria-hidden>
      <svg className="lin-wires">
        <defs>
          {["lin-arrow", "lin-arrow-on"].map((id) => (
            <marker key={id} id={id} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto">
              <path d="M0,1 L9,5 L0,9 z" />
            </marker>
          ))}
        </defs>
        {curves.map(({ line, d }) => (
          <g
            key={line.id}
            onClick={(e) => {
              e.stopPropagation(); // a click on the background clears the highlight
              onOpen(line);
            }}
          >
            {line.mappings.size > 0 && <path d={d} className="lin-line__hit" />}
            <path
              d={d}
              className="lin-line"
              data-line={line.id}
              data-path={state(line)}
              data-cycle={line.isCycle || undefined}
              data-outside={(flowId && !line.flowIds.has(flowId)) || undefined}
              markerEnd={state(line) === "on" ? "url(#lin-arrow-on)" : "url(#lin-arrow)"}
            />
          </g>
        ))}
      </svg>
      {curves.map(({ line, midX, midY }) => {
        const text = [line.isCycle && "Cycle", line.mappings.size > 1 && `${line.mappings.size} mappings`].filter(Boolean).join(", ");
        return (
          text && (
            <span key={line.id} className="lin-line__label" data-path={state(line)} data-cycle={line.isCycle || undefined} style={{ left: midX, top: midY }}>
              {text}
            </span>
          )
        );
      })}
    </div>
  );
}

/**
 * US-2302: the datasets of a lineage as cards, sources to the left of the start and targets to the
 * right. US-2303: lines join the columns, and a click on a column highlights its path. US-2304: a
 * click on a line shows its mappings. US-2307: without a start, it shows whole flows with the cards
 * closed; with `flowId`, the hops of other flows are dashed.
 */
export function LineageDiagram({
  startId,
  flowId,
  data,
}: {
  startId?: string;
  flowId?: string;
  data: LineageSteps | LineageGraph;
}) {
  const ranks = useMemo(() => layOut(startId, data), [startId, data]);
  const lines = useMemo(() => linesOf(data), [data]);
  const planeRef = useRef<HTMLDivElement>(null);
  const [curves, setCurves] = useState<Curve[]>([]);
  const [openLine, setOpenLine] = useState<Line | null>(null);

  const hopLines = useMemo(() => ("hops" in data ? hopLinesOf(data) : []), [data]);

  const { state } = useLocation();
  const [params, setParams] = useSearchParams();
  const columnParam = params.get("column");
  const selectedId = lines.some((l) => l.source.id === columnParam || l.target.id === columnParam) ? columnParam : null;
  const path = useMemo(() => (selectedId ? pathOf(selectedId, lines) : null), [selectedId, lines]);
  const datasetsOn = (columnPath: Path) =>
    ranks.flat().flatMap((c) => (c.columns.some((f) => columnPath?.columnIds.has(f.id)) ? [c.dataset.dataset_id] : []));
  const [openIds, setOpenIds] = useState(
    () => new Set("hops" in data ? datasetsOn(path) : ranks.flat().map((c) => c.dataset.dataset_id)),
  );
  const toggle = (id: string) =>
    setOpenIds((was) => {
      const now = new Set(was);
      if (!now.delete(id)) now.add(id);
      return now;
    });
  const drawn = useMemo(() => {
    const columnLines = lines.filter((l) => openIds.has(l.source.dataset_id) || openIds.has(l.target.dataset_id));
    const joined = new Set(columnLines.map((l) => `${l.source.dataset_id}:${l.target.dataset_id}`));
    return [...columnLines, ...hopLines.filter((l) => !joined.has(l.id))];
  }, [lines, hopLines, openIds]);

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

  // Every change that moves a row also changes the height of a card.
  useEffect(() => {
    const plane = planeRef.current!;
    const observer = new ResizeObserver(() => setCurves(curvesOf(plane, drawn)));
    for (const card of plane.querySelectorAll("article")) observer.observe(card);
    return () => observer.disconnect();
  }, [drawn, ranks]);

  useEffect(() => {
    if (!selectedId || openLine) return; // Escape closes the line's panel first
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) select(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selectedId, openLine, select]);

  return (
    <>
      <div
        className="lin-viewport"
        role="region"
        aria-label="Lineage diagram"
        tabIndex={0}
        onClick={(e) => {
          if (selectedId && !(e.target as Element).closest("article")) select(null);
        }}
      >
        <div className="lin-plane" ref={planeRef}>
          {ranks.map((cards) => (
            <div key={cards[0]!.dataset.dataset_id} className="lin-rank">
              {cards.map((card) => (
                <DatasetCard
                  key={card.dataset.dataset_id}
                  card={card}
                  isStart={card.dataset.dataset_id === startId}
                  isOpen={openIds.has(card.dataset.dataset_id)}
                  onToggle={() => toggle(card.dataset.dataset_id)}
                  selectedId={selectedId}
                  path={path}
                  onSelect={(id) => {
                    if (id === selectedId) return select(null);
                    select(id);
                    setOpenIds((was) => new Set([...was, ...datasetsOn(pathOf(id, lines))]));
                  }}
                />
              ))}
            </div>
          ))}
          <Lines curves={curves} path={path} flowId={flowId} onOpen={setOpenLine} />
        </div>
      </div>
      <Dialog
        open={openLine !== null}
        variant="drawer"
        title={openLine ? `${openLine.source.path} to ${openLine.target.path}` : ""}
        onClose={() => setOpenLine(null)}
      >
        {openLine && <LineageLineDetails key={openLine.id} steps={[...openLine.mappings.values()]} />}
      </Dialog>
    </>
  );
}
