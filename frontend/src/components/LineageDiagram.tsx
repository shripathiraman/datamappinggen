import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { api, errorText } from "../api/client";
import type { CatalogueField, LineageFieldRef, LineageHopEdge, LineageSteps } from "../api/types";
import { DatasetKindBadge } from "../pages/SystemDetailPage";
import { datasetUrl } from "../routes";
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

function DatasetCard({ card, isStart }: { card: Card; isStart: boolean }) {
  const { dataset, columns } = card;
  const [showMore, setShowMore] = useState(false);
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
  const row = (c: Column, muted: boolean) => (
    <li key={c.id} className={muted ? "lin-col muted" : "lin-col"}>
      <code title={c.path}>{c.path}</code>
      {c.sensitive && <SensitiveBadge compact />}
      {c.missing_in_source && <span className="tag tag--warn">Missing in source</span>}
      {muted && <span className="sr-only">not in this lineage</span>}
    </li>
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
        {(cut ? columns.slice(0, FIRST_COLUMNS) : columns).map((c) => row(c, false))}
        {unmapped?.map((c) => row(c, true))}
      </ul>
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      <div className="lin-node__foot">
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

/** US-2302: the datasets of a lineage as cards, sources to the left of the start and targets to the right. */
export function LineageDiagram({ startId, data }: { startId: string; data: LineageSteps }) {
  const ranks = useMemo(() => layOut(startId, data), [startId, data]);
  return (
    <div className="lin-viewport" role="region" aria-label="Lineage diagram" tabIndex={0}>
      {ranks.map((cards) => (
        <div key={cards[0]!.dataset.dataset_id} className="lin-rank">
          {cards.map((card) => (
            <DatasetCard key={card.dataset.dataset_id} card={card} isStart={card.dataset.dataset_id === startId} />
          ))}
        </div>
      ))}
    </div>
  );
}
