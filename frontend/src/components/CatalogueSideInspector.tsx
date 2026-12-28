import { Activity, ArrowRight, ExternalLink, GitFork, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { api, errorText } from "../api/client";
import {
  DATASET_KIND_LABEL,
  SYSTEM_KIND_LABEL,
  USAGE_SIDE_LABEL,
  type FieldUsage,
  type Usage,
  type TreeDataset,
  type TreeSystem,
} from "../api/types";
import { usageTotals } from "../api/usage";
import { fieldLineageUrl, mappingUrl } from "../routes";
import { fieldConstraintsText, formatFieldType, type SelectedNode } from "./CatalogueTree";
import { SensitiveBadge } from "./SensitiveBadge";

export function CatalogueSideInspector({
  selected,
  onSelectSystem,
  onSelectDataset,
  onClose,
  usageCache,
  onCacheUsage,
}: {
  selected: SelectedNode;
  onSelectSystem: (sys: TreeSystem) => void;
  onSelectDataset: (sys: TreeSystem, ds: TreeDataset) => void;
  onClose: () => void;
  usageCache: ReadonlyMap<string, Usage>;
  onCacheUsage: (key: string, data: Usage) => void;
}) {
  const usageKey =
    selected.kind === "dataset"
      ? `dataset:${selected.dataset.id}`
      : selected.kind === "field"
        ? `field:${selected.field.id}`
        : null;
  const usage = usageKey ? (usageCache.get(usageKey) ?? null) : null;
  const [errorState, setErrorState] = useState<{ key: string; message: string } | null>(null);
  const usageError = errorState && errorState.key === usageKey ? errorState.message : null;

  useEffect(() => {
    if (!usageKey || selected.kind === "system" || usageCache.has(usageKey)) {
      return;
    }

    let active = true;
    const path =
      selected.kind === "dataset"
        ? `/datasets/${selected.dataset.id}/usage`
        : `/fields/${selected.field.id}/usage`;

    api<Usage>(path)
      .then((data) => {
        if (!active) return;
        onCacheUsage(usageKey, data);
      })
      .catch((err) => {
        if (!active) return;
        setErrorState({ key: usageKey, message: errorText(err) });
      });

    return () => {
      active = false;
    };
  }, [usageKey, selected, usageCache, onCacheUsage]);

  const location = useLocation();
  const linkState = { fromCatalogue: `${location.pathname}${location.search}` };

  const sys = selected.system;
  const ds = selected.kind === "dataset" || selected.kind === "field" ? selected.dataset : null;
  const field = selected.kind === "field" ? selected.field : null;

  const totalSystemFields = sys.field_count ?? sys.datasets.reduce((acc, d) => acc + d.fields.length, 0);
  const totalSystemDatasets = sys.dataset_count ?? sys.datasets.length;
  const totalDatasetFields = ds ? (ds.field_count ?? ds.fields.length) : 0;

  return (
    <aside className="cat-inspector" aria-label="Catalogue item details">
      <div className="cat-inspector__head">
        <div className="cat-inspector__crumbs">
          {selected.kind === "system" ? (
            <span className="muted">System</span>
          ) : (
            <nav aria-label="Hierarchy breadcrumb" className="cat-crumbs">
              <button type="button" className="cat-crumb" onClick={() => onSelectSystem(sys)}>
                {sys.name}
              </button>
              {field && ds && (
                <>
                  <span aria-hidden className="muted">›</span>
                  <button type="button" className="cat-crumb" onClick={() => onSelectDataset(sys, ds)}>
                    {ds.name}
                  </button>
                </>
              )}
            </nav>
          )}
        </div>
        <button
          type="button"
          className="btn btn--ghost btn--sm cat-inspector__close"
          onClick={onClose}
          aria-label="Close details panel"
        >
          <X aria-hidden size={16} />
        </button>
      </div>

      <div className="cat-inspector__title-block">
        {field ? (
          <>
            <h2 className="cat-inspector__title cat-inspector__title--mono">{field.path}</h2>
            <p className="cat-inspector__subtitle">
              <code>{formatFieldType(field)}</code>
              {fieldConstraintsText(field).map((c) => (
                <span key={c}> · {c}</span>
              ))}
            </p>
          </>
        ) : ds ? (
          <>
            <h2 className="cat-inspector__title">{ds.name}</h2>
            <p className="cat-inspector__subtitle num">
              {DATASET_KIND_LABEL[ds.kind]} · {totalDatasetFields} {totalDatasetFields === 1 ? "field" : "fields"}
            </p>
          </>
        ) : (
          <>
            <h2 className="cat-inspector__title">{sys.name}</h2>
            <p className="cat-inspector__subtitle num">
              {SYSTEM_KIND_LABEL[sys.kind]} · {totalSystemDatasets} {totalSystemDatasets === 1 ? "dataset" : "datasets"} · {totalSystemFields}{" "}
              {totalSystemFields === 1 ? "field" : "fields"}
            </p>
          </>
        )}
      </div>

      <div className="cat-inspector__actions">
        {field && ds && (
          <>
            <Link className="btn btn--primary btn--sm" to={`/datasets/${ds.id}?field=${field.id}`} state={linkState}>
              <ExternalLink aria-hidden size={14} />
              Open field
            </Link>
            <Link className="btn btn--secondary btn--sm" to={fieldLineageUrl(field.id)} state={linkState}>
              <GitFork aria-hidden size={14} />
              Lineage
            </Link>
            <Link className="btn btn--secondary btn--sm" to={`/fields/${field.id}/impact`} state={linkState}>
              <Activity aria-hidden size={14} />
              Impact
            </Link>
          </>
        )}
        {!field && ds && (
          <>
            <Link className="btn btn--primary btn--sm" to={`/datasets/${ds.id}`} state={linkState}>
              <ExternalLink aria-hidden size={14} />
              Open dataset
            </Link>
            <Link className="btn btn--secondary btn--sm" to={`/datasets/${ds.id}/impact`} state={linkState}>
              <Activity aria-hidden size={14} />
              Impact report
            </Link>
          </>
        )}
        {!field && !ds && (
          <Link className="btn btn--primary btn--sm" to={`/systems/${sys.id}`} state={linkState}>
            <ExternalLink aria-hidden size={14} />
            Open system
          </Link>
        )}
      </div>

      <section className="cat-inspector__section" aria-label="Properties">
        <h3 className="cat-inspector__section-title">Details</h3>
        <dl className="cat-dl">
          {selected.kind === "system" && (
            <>
              <dt>Kind</dt>
              <dd>{SYSTEM_KIND_LABEL[sys.kind]}</dd>
              <dt>Owner</dt>
              <dd>{sys.owner ?? <span className="muted">—</span>}</dd>
              <dt>Description</dt>
              <dd>{sys.description ?? <span className="muted">—</span>}</dd>
            </>
          )}
          {selected.kind === "dataset" && ds && (
            <>
              <dt>Kind</dt>
              <dd>{DATASET_KIND_LABEL[ds.kind]}</dd>
              <dt>Physical name</dt>
              <dd>{ds.physical_name ? <code>{ds.physical_name}</code> : <span className="muted">—</span>}</dd>
              <dt>Description</dt>
              <dd>{ds.description ?? <span className="muted">—</span>}</dd>
            </>
          )}
          {selected.kind === "field" && field && (
            <>
              <dt>Business name</dt>
              <dd>{field.business_name ?? <span className="muted">—</span>}</dd>
              <dt>Data type</dt>
              <dd>
                <code>{formatFieldType(field)}</code>
              </dd>
              <dt>Constraints</dt>
              <dd>
                {field.nullable ? "Nullable" : "Required (not null)"}
                {field.is_key ? " · Primary key" : ""}
                {field.sensitive ? <SensitiveBadge /> : null}
                {field.missing_in_source ? (
                  <span className="badge badge--warn cat-inspector__badge">Missing in source</span>
                ) : null}
              </dd>
              <dt>Example</dt>
              <dd>{field.example ? <code>{field.example}</code> : <span className="muted">—</span>}</dd>
              <dt>Description</dt>
              <dd>{field.description ?? <span className="muted">—</span>}</dd>
            </>
          )}
        </dl>
      </section>

      {selected.kind === "system" ? (
        <section className="cat-inspector__section" aria-label="Datasets in system">
          <h3 className="cat-inspector__section-title num">Datasets ({totalSystemDatasets})</h3>
          {sys.datasets.length === 0 ? (
            <p className="muted">
              {totalSystemDatasets > 0
                ? "Datasets are hidden by the active filter."
                : "No datasets registered under this system yet."}
            </p>
          ) : (
            <ul className="cat-ref-list">
              {sys.datasets.map((d) => {
                const dsFieldsCount = d.field_count ?? d.fields.length;
                return (
                  <li key={d.id}>
                    <button type="button" className="cat-ref-card cat-ref-card--btn" onClick={() => onSelectDataset(sys, d)}>
                      <span className="cat-ref-card__title">{d.name}</span>
                      <span className="cat-ref-card__meta num">
                        {DATASET_KIND_LABEL[d.kind]} · {dsFieldsCount} {dsFieldsCount === 1 ? "field" : "fields"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : (
        <section className="cat-inspector__section" aria-label="Mapping references">
          <UsageSummary
            noun={selected.kind}
            usage={usage}
            error={usageError}
            showField={selected.kind === "dataset"}
            linkState={linkState}
          />
        </section>
      )}
    </aside>
  );
}

function UsageSummary({
  noun,
  usage,
  error,
  showField,
  linkState,
}: {
  noun: "dataset" | "field";
  usage: Usage | null;
  error: string | null;
  showField: boolean;
  linkState: { fromCatalogue: string };
}) {
  if (error) {
    return (
      <>
        <h3 className="cat-inspector__section-title">Used in</h3>
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      </>
    );
  }
  if (usage === null) {
    return (
      <>
        <h3 className="cat-inspector__section-title">Used in</h3>
        <p className="muted">Loading mapping references…</p>
      </>
    );
  }
  const { usages } = usage;
  const { mappings: mappingsCount, flows: flowsCount, hidden } = usageTotals(usage, noun);

  // Group usages by Flow -> Hop so multiple mappings on the same hop don't repeat project/flow/hop chrome.
  type HopGroup = {
    key: string;
    flow: FieldUsage["flow"];
    source_node: FieldUsage["source_node"];
    target_node: FieldUsage["target_node"];
    items: FieldUsage[];
  };
  const hopGroups: HopGroup[] = [];
  const byKey = new Map<string, HopGroup>();
  for (const u of usages) {
    const k = `${u.flow.id}:${u.source_node.id}:${u.target_node.id}`;
    let group = byKey.get(k);
    if (!group) {
      group = { key: k, flow: u.flow, source_node: u.source_node, target_node: u.target_node, items: [] };
      byKey.set(k, group);
      hopGroups.push(group);
    }
    group.items.push(u);
  }

  return (
    <>
      <h3 className="cat-inspector__section-title num">
        Used in ({mappingsCount} {mappingsCount === 1 ? "mapping" : "mappings"} · {flowsCount}{" "}
        {flowsCount === 1 ? "flow" : "flows"})
      </h3>
      {hidden && <p>{hidden}</p>}
      {mappingsCount === 0 ? (
        <p className="muted">No flow uses this {noun} yet.</p>
      ) : (
        <ul className="cat-ref-list">
          {hopGroups.map((group) => (
            <li key={group.key} className="cat-ref-group">
              <div className="cat-ref-group__head">
                <span className="cat-ref-card__title">
                  <span className="muted">{group.flow.project_name} › </span>
                  {group.flow.name}
                </span>
                <span className="cat-ref-card__hop">
                  {group.source_node.name}
                  <ArrowRight aria-hidden size={12} />
                  {group.target_node.name}
                </span>
              </div>
              <ul className="cat-ref-group__items">
                {group.items.map((u) => (
                  <li key={`${u.mapping_id}:${u.field_id}:${u.side}`}>
                    <Link
                      className="cat-ref-item"
                      to={mappingUrl(u.flow.id, u.target_node.id, u.mapping_id, null, group.source_node.id)}
                      state={linkState}
                    >
                      <span className="cat-ref-item__side">
                        {USAGE_SIDE_LABEL[u.side]}
                      </span>
                      {showField ? (
                        <code className="cat-ref-item__path">{u.field_path}</code>
                      ) : (
                        <span className="cat-ref-item__path">Open mapping</span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
