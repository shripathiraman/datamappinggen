import { X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { errorText } from "../api/client";
import { hopApi, type Hop } from "../api/mappings";
import type { LineageDataset, LineageFieldRef, LineageHop, LineageHopEdge, LineageSteps } from "../api/types";
import { datasetImpactUrl, datasetLineageUrl, datasetUrl, flowUrl, hopUrl, lineageUrl, withDepth } from "../routes";
import type { Line } from "./LineageDiagram";
import { LineageLineDetails } from "./LineageLineDetails";

/** What was clicked: a dataset, a line between columns, or the hops from one dataset to another. */
export interface Picked {
  datasetId?: string;
  line?: Line;
  hops?: LineageHop[];
}

const progress = (h: LineageHop) => (h.percent === null ? "no target fields yet" : `${h.percent}% complete`);

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="cat-inspector__section">
      <h3 className="cat-inspector__section-title">
        {title}
        {count !== undefined && ` (${count})`}
      </h3>
      {count === 0 ? <p className="muted">None</p> : children}
    </section>
  );
}

function PickButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="lin-pick" onClick={onClick}>
      {children}
    </button>
  );
}

const LEGEND = [
  { text: "Mapping or hop" },
  { text: "Path of the chosen column", "data-path": "on" },
  { text: "Cycle", "data-cycle": true },
  { text: "Sensitive field, when highlighted", "data-sensitive": true },
];

function Overview({ data, hasOtherFlows, onPick }: { data: LineageSteps; hasOtherFlows: boolean; onPick: (p: Picked) => void }) {
  const shared = data.datasets.filter((d) => d.flows.length > 1);
  const flows = [...new Map(data.hops.map((h) => [h.flow.id, h.flow])).values()];
  return (
    <>
      <p className="muted">Click a dataset, a line or a column to see what is behind it.</p>
      <dl className="cat-dl">
        <dt>Datasets</dt>
        <dd>{data.datasets.length}</dd>
        <dt>Hops</dt>
        <dd>{data.hops.length}</dd>
        <dt>Shared</dt>
        <dd>{shared.length}</dd>
        <dt>Mappings</dt>
        <dd>{data.hops.reduce((sum, h) => sum + h.mapped, 0)}</dd>
      </dl>
      <Section title="Lines">
        <ul className="lin-list lin-legend">
          {[...LEGEND, ...(hasOtherFlows ? [{ text: "Hop of another flow", "data-outside": true }] : [])].map(({ text, ...look }) => (
            <li key={text}>
              <svg aria-hidden>
                <path d="M0,4 H36" className="lin-line" {...look} />
              </svg>
              {text}
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Shared datasets" count={shared.length}>
        <ul className="lin-list">
          {shared.map((d) => (
            <li key={d.id}>
              <PickButton onClick={() => onPick({ datasetId: d.id })}>{d.name}</PickButton>
              <span className="muted">
                {d.system_name}, {d.flows.length} flows
              </span>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Flows" count={flows.length}>
        <ul className="lin-list">
          {flows.map((f) => (
            <li key={f.id}>
              <Link to={lineageUrl("flow", f.id)}>{f.name}</Link>
              <span className="muted">{f.project_name}</span>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

function DatasetDetails({
  dataset,
  columns,
  data,
  onPick,
  onPickColumn,
}: {
  dataset: LineageDataset;
  columns: LineageFieldRef[];
  data: LineageSteps;
  onPick: (p: Picked) => void;
  onPickColumn: (id: string) => void;
}) {
  const { datasetId } = useParams();
  const depth = useSearchParams()[0].get("depth") ?? undefined;
  const hopList = (title: string, hops: LineageHop[]) => (
    <Section title={title} count={hops.length}>
      <ul className="lin-list">
        {hops.map((h) => (
          <li key={`${h.source_node.id}:${h.target_node.id}`}>
            <PickButton onClick={() => onPick({ hops: [h] })}>
              {h.source_node.name} to {h.target_node.name}
            </PickButton>
            <span className="muted">
              {h.flow.name}, {progress(h)}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
  return (
    <>
      <p className="muted">{dataset.system_name}</p>
      <div className="cat-inspector__actions">
        {dataset.id !== datasetId && (
          <Link className="btn btn--secondary btn--sm" to={withDepth(datasetLineageUrl(dataset.id), depth)}>
            Focus here
          </Link>
        )}
        <Link className="btn btn--secondary btn--sm" to={datasetUrl(dataset.id)}>
          Open dataset
        </Link>
        <Link className="btn btn--secondary btn--sm" to={datasetImpactUrl(dataset.id)}>
          Impact report
        </Link>
      </div>
      <Section title="Flows" count={dataset.flows.length}>
        <ul className="lin-list">
          {dataset.flows.map((f) => (
            <li key={f.id}>
              <Link to={flowUrl(f.id)}>{f.name}</Link>
              <span className="muted">{f.project_name}</span>
            </li>
          ))}
        </ul>
      </Section>
      {hopList("Hops before", data.hops.filter((h) => h.target_dataset_id === dataset.id))}
      {hopList("Hops after", data.hops.filter((h) => h.source_dataset_id === dataset.id))}
      <Section title="Mapped columns" count={columns.length}>
        <ul className="lin-list">
          {columns.map((c) => (
            <li key={c.id}>
              <PickButton onClick={() => onPickColumn(c.id)}>
                <code>{c.path}</code>
              </PickButton>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

function HopDetails({ hop }: { hop: LineageHop }) {
  const [saved, setSaved] = useState<{ hop: Hop; questions: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { flow, source_node: source, target_node: target } = hop;

  useEffect(() => {
    let current = true;
    Promise.all([hopApi.get(flow.id, source.id, target.id), hopApi.openQuestions(flow.id)]).then(
      ([res, questions]) =>
        current &&
        setSaved({ hop: res, questions: questions.filter((q) => q.source_node_id === source.id && q.target_node_id === target.id).length }),
      (err: unknown) => current && setError(errorText(err)),
    );
    return () => {
      current = false;
    };
  }, [flow.id, source.id, target.id]);

  const paths = new Map([...(saved?.hop.source_fields ?? []), ...(saved?.hop.target_fields ?? [])].map((f) => [f.id, f.path]));
  const mapped = saved?.hop.mappings.filter((m) => m.mapped && m.transform_type !== "not_needed") ?? [];
  const notNeeded = saved?.hop.mappings.filter((m) => m.transform_type === "not_needed") ?? [];
  return (
    <section className="stack stack--tight lin-mapping" aria-label={`Hop in ${flow.name}`}>
      <dl className="cat-dl">
        <dt>Project</dt>
        <dd>{flow.project_name}</dd>
        <dt>Flow</dt>
        <dd>
          <Link to={flowUrl(flow.id)}>{flow.name}</Link>
        </dd>
        <dt>Progress</dt>
        <dd>
          {hop.mapped + hop.not_needed} of {hop.total} fields, {progress(hop)}
        </dd>
        <dt>Questions</dt>
        <dd>{saved ? `${saved.questions} open` : "…"}</dd>
      </dl>
      <div className="actions">
        <Link className="btn btn--secondary btn--sm" to={hopUrl(flow.id, target.id, null, source.id)}>
          Open mapping
        </Link>
      </div>
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      {saved && (
        <>
          <Section title="Mappings" count={mapped.length}>
            <ul className="lin-list">
              {mapped.map((m) => (
                <li key={m.id}>
                  <code>{paths.get(m.target_field_id)}</code>
                  <span>
                    <span className="badge">{m.transform_type}</span>
                    {m.source_field_ids.length > 0 && (
                      <>
                        {" "}
                        from <code>{m.source_field_ids.map((id) => paths.get(id)).join(", ")}</code>
                      </>
                    )}
                  </span>
                  {m.rule && <code className="lineage__rule">{m.rule}</code>}
                </li>
              ))}
            </ul>
          </Section>
          <Section title="Not needed" count={notNeeded.length}>
            <ul className="lin-list">
              {notNeeded.map((m) => (
                <li key={m.id}>
                  <code>{paths.get(m.target_field_id)}</code>
                  <span className="muted">{m.rule}</span>
                </li>
              ))}
            </ul>
          </Section>
        </>
      )}
    </section>
  );
}

function TraceSteps({ title, steps, side }: { title: string; steps: LineageHopEdge[]; side: "source_field" | "target_field" }) {
  return (
    <Section title={title} count={steps.length}>
      <ol className="lin-list">
        {steps.map((e) => (
          <li key={`${e.mapping_id}:${e.source_field.id}`}>
            <span>
              <span className="badge">Hop {e.hop}</span> {e[side].dataset_name} › <code>{e[side].path}</code>
            </span>
            <Link to={flowUrl(e.flow.id)}>{e.flow.name}</Link>
            <span>
              <span className="badge">{e.transform_type}</span>
              {e.rule && <code className="lineage__rule">{e.rule}</code>}
            </span>
          </li>
        ))}
      </ol>
    </Section>
  );
}

/** US-2309: explains what is clicked in the lineage diagram; an overview while nothing is. */
export function LineagePanel({
  data,
  picked,
  column,
  columnsOf,
  hasOtherFlows,
  onPick,
  onPickColumn,
  onClear,
}: {
  data: LineageSteps;
  picked: Picked | null;
  /** The highlighted column with the steps on its path. */
  column: { id: string; upstream: LineageHopEdge[]; downstream: LineageHopEdge[] } | null;
  columnsOf: (datasetId: string) => LineageFieldRef[];
  hasOtherFlows: boolean;
  onPick: (picked: Picked) => void;
  onPickColumn: (id: string) => void;
  onClear: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (picked) headingRef.current!.focus();
  }, [picked]);

  const dataset = data.datasets.find((d) => d.id === picked?.datasetId);
  let title = "Overview";
  let body = <Overview data={data} hasOtherFlows={hasOtherFlows} onPick={onPick} />;
  if (dataset) {
    title = dataset.name;
    body = <DatasetDetails dataset={dataset} columns={columnsOf(dataset.id)} data={data} onPick={onPick} onPickColumn={onPickColumn} />;
  } else if (picked?.line) {
    title = `${picked.line.source.path} to ${picked.line.target.path}`;
    body = <LineageLineDetails key={picked.line.id} steps={[...picked.line.mappings.values()]} />;
  } else if (picked?.hops) {
    title = `${picked.hops[0]!.source_node.name} to ${picked.hops[0]!.target_node.name}`;
    body = (
      <>
        {picked.hops.map((h) => (
          <HopDetails key={`${h.source_node.id}:${h.target_node.id}`} hop={h} />
        ))}
      </>
    );
  } else if (column) {
    const field = [...column.downstream.map((e) => e.source_field), ...column.upstream.map((e) => e.target_field)].find((f) => f.id === column.id)!;
    title = field.path;
    body = (
      <>
        <p className="muted">
          {field.system_name} › {field.dataset_name}
        </p>
        <TraceSteps title="Upstream" steps={column.upstream} side="source_field" />
        <TraceSteps title="Downstream" steps={column.downstream} side="target_field" />
      </>
    );
  }

  return (
    <aside className="lin-panel" aria-labelledby="lineage-panel-title">
      <div className="cat-inspector__head">
        <h2 id="lineage-panel-title" ref={headingRef} tabIndex={-1} className="cat-inspector__title">
          {title}
        </h2>
        {(picked || column) && (
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => {
              headingRef.current!.focus(); // this button goes away
              onClear();
            }}
          >
            <X aria-hidden size={16} />
            {picked ? "Close" : "Clear trace"}
          </button>
        )}
      </div>
      {body}
    </aside>
  );
}
