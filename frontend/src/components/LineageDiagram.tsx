import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { api, errorText } from "../api/client";
import type { CatalogueField, LineageFieldRef, LineageHopEdge, LineageSteps } from "../api/types";
import { DatasetKindBadge } from "../pages/SystemDetailPage";
import { datasetUrl } from "../routes";
import { Dialog } from "./Dialog";
import { LineageLineDetails } from "./LineageLineDetails";
import { SensitiveBadge } from "./SensitiveBadge";

const FIRST_COLUMNS = 15;

type Column = Pick<CatalogueField, "id" | "path" | "sensitive" | "missing_in_source">;

interface Card {
  dataset: LineageFieldRef;
  columns: LineageFieldRef[];
}

/** How many steps each dataset is away from the start: the longest way there, loops left out. */
function distances(startId: string, edges: LineageHopEdge[], side: "upstream" | "downstream"): Map<string, number> {
  const next = new Map<string, Set<string>>();
  for (const e of edges) {
    const [from, to] = side === "downstream" ? [e.source_field, e.target_field] : [e.target_field, e.source_field];
    next.set(from.dataset_id, (next.get(from.dataset_id) ?? new Set()).add(to.dataset_id));
  }
  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    seen.add(id);
    for (const to of next.get(id) ?? []) if (!seen.has(to)) visit(to);
    order.unshift(id);
  };
  visit(startId);

  const distance = new Map([[startId, 0]]);
  order.forEach((id, i) => {
    for (const to of next.get(id) ?? []) {
      // A link to an earlier dataset closes a loop.
      if (order.indexOf(to) > i) distance.set(to, Math.max(distance.get(to) ?? 0, distance.get(id)! + 1));
    }
  });
  return distance;
}

/** One card per dataset, in ranks from the furthest source (left) to the furthest target (right). */
function layOut(startId: string, data: LineageSteps): Card[][] {
  const cards = new Map<string, Card>();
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
  const up = distances(startId, data.upstream, "upstream");
  const down = distances(startId, data.downstream, "downstream");
  const ranks = new Map<number, Card[]>();
  for (const [id, card] of cards) {
    card.columns.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
    // A dataset on both sides (a loop) stays with the sources.
    const upstream = up.get(id);
    const rank = upstream === undefined ? down.get(id)! : -upstream;
    ranks.set(rank, [...(ranks.get(rank) ?? []), card]);
  }
  return [...ranks].sort(([a], [b]) => a - b).map(([, list]) => list);
}

/** All mappings from one column to another, drawn as one line. */
interface Line {
  id: string;
  source: LineageFieldRef;
  target: LineageFieldRef;
  /** By mapping id: the same step can be both upstream and downstream. */
  mappings: Map<string, LineageHopEdge>;
  isCycle: boolean;
}

function linesOf(data: LineageSteps): Line[] {
  const lines = new Map<string, Line>();
  for (const e of [...data.upstream, ...data.downstream]) {
    const id = `${e.source_field.id}:${e.target_field.id}`;
    const line = lines.get(id) ?? { id, source: e.source_field, target: e.target_field, mappings: new Map(), isCycle: false };
    lines.set(id, line);
    line.mappings.set(e.mapping_id, e);
    line.isCycle ||= e.is_cycle;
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

/** Where each line runs, measured from the rows on screen; a hidden column's line ends at "Show N more". */
function curvesOf(plane: HTMLElement, lines: Line[]): Curve[] {
  const origin = plane.getBoundingClientRect();
  const rows = new Map<string, DOMRect>();
  for (const el of plane.querySelectorAll<HTMLElement>("[data-line-end]")) rows.set(el.dataset.lineEnd!, el.getBoundingClientRect());
  const rowOf = (field: LineageFieldRef) => rows.get(field.id) ?? rows.get(field.dataset_id)!;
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
  selectedId,
  path,
  onSelect,
}: {
  card: Card;
  isStart: boolean;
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
      <header className="lin-node__head">
        <h2 id={titleId} className="lin-node__title">
          <Link to={datasetUrl(dataset.dataset_id)} title={dataset.dataset_name}>
            {dataset.dataset_name}
          </Link>
          {isStart && <span className="tag">Start</span>}
        </h2>
        <span className="lin-node__sub">{dataset.system_name}</span>
        <span className="lin-node__sub">
          <DatasetKindBadge kind={dataset.dataset_kind} />
          <span>
            {columns.length} {columns.length === 1 ? "column" : "columns"}
          </span>
        </span>
      </header>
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
      <div className="lin-node__foot" data-line-end={dataset.dataset_id}>
        {cut && (
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setShowMore(true)}>
            Show {columns.length - FIRST_COLUMNS} more
          </button>
        )}
        <button type="button" className="btn btn--ghost btn--sm" onClick={toggleAll} aria-pressed={unmapped !== null}>
          Show all columns
        </button>
      </div>
    </article>
  );
}

/** One line per column pair (US-2303). For screen readers, the Table view says the same in words. */
function Lines({ curves, path, onOpen }: { curves: Curve[]; path: Path; onOpen: (line: Line) => void }) {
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
            <path d={d} className="lin-line__hit" />
            <path
              d={d}
              className="lin-line"
              data-line={line.id}
              data-path={state(line)}
              data-cycle={line.isCycle || undefined}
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
 * click on a line shows its mappings.
 */
export function LineageDiagram({ startId, data }: { startId: string; data: LineageSteps }) {
  const ranks = useMemo(() => layOut(startId, data), [startId, data]);
  const lines = useMemo(() => linesOf(data), [data]);
  const planeRef = useRef<HTMLDivElement>(null);
  const [curves, setCurves] = useState<Curve[]>([]);
  const [openLine, setOpenLine] = useState<Line | null>(null);

  const { state } = useLocation();
  const [params, setParams] = useSearchParams();
  const columnParam = params.get("column");
  const selectedId = lines.some((l) => l.source.id === columnParam || l.target.id === columnParam) ? columnParam : null;
  const path = useMemo(() => (selectedId ? pathOf(selectedId, lines) : null), [selectedId, lines]);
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
    const observer = new ResizeObserver(() => setCurves(curvesOf(plane, lines)));
    for (const card of plane.querySelectorAll("article")) observer.observe(card);
    return () => observer.disconnect();
  }, [lines, ranks]);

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
                  selectedId={selectedId}
                  path={path}
                  onSelect={(id) => select(id === selectedId ? null : id)}
                />
              ))}
            </div>
          ))}
          <Lines curves={curves} path={path} onOpen={setOpenLine} />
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
