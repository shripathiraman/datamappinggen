import { Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, errorText } from "../api/client";
import { DATASET_KIND_LABEL, DATASET_KINDS, SYSTEM_KIND_LABEL, SYSTEM_KINDS, type SearchEntity, type SearchHit, type SearchResult } from "../api/types";
import { SelectField, TextField } from "../components/Field";
import { DatasetKindBadge } from "./SystemDetailPage";
import { SystemKindBadge } from "./SystemsPage";

const ENTITY_LABEL: Record<SearchEntity, string> = { system: "System", dataset: "Dataset", field: "Field" };
const FILTERS = ["q", "entity", "system_kind", "dataset_kind", "data_type"] as const;
type Filter = (typeof FILTERS)[number];
const DEBOUNCE_MS = 250;

/** Where a hit opens: the system page, the dataset page, or the dataset page with the field open. */
function hitUrl(h: SearchHit): string {
  if (h.entity === "system") return `/systems/${h.id}`;
  if (h.entity === "dataset") return `/datasets/${h.id}`;
  return `/datasets/${h.dataset_id}?field=${h.id}`;
}

/**
 * US-206: filter every system, dataset and field by text, kind and type, each hit shown with its
 * full path `system › dataset › path`. Filters live in the URL so a result can be shared.
 */
export function CataloguePage() {
  const [params, setParams] = useSearchParams();
  const value = (k: Filter) => params.get(k) ?? "";
  // The text box updates at once; the request waits until typing pauses.
  const [text, setText] = useState(value("q"));
  const [result, setResult] = useState<SearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [types, setTypes] = useState<string[]>([]);
  const query = FILTERS.filter((k) => params.get(k)).map((k) => `${k}=${encodeURIComponent(params.get(k) ?? "")}`).join("&");

  // React Router's functional setParams gets the params of the last render, not of the last
  // call, so two quick changes (clear one filter, pick another) would undo the first. Build each
  // change on the latest params we asked for instead.
  const latest = useRef(params);
  useEffect(() => {
    latest.current = params;
  }, [params]);
  function setFilter(k: Filter, v: string) {
    const next = new URLSearchParams(latest.current);
    if (v.trim()) next.set(k, v);
    else next.delete(k);
    latest.current = next;
    setParams(next, { replace: true });
  }

  useEffect(() => {
    const t = setTimeout(() => {
      if (text !== value("q")) setFilter("q", text);
    }, DEBOUNCE_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the typed text restarts the wait
  }, [text]);

  useEffect(() => {
    let current = true; // drop a slow answer to an older filter
    api<SearchResult>(`/catalogue/search${query ? `?${query}` : ""}`).then(
      (r) => {
        if (!current) return;
        setResult(r);
        setError(null);
      },
      (e) => current && setError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, [query]);

  useEffect(() => {
    api<string[]>("/catalogue/data-types").then(setTypes, () => setTypes([]));
  }, []);

  const fieldsOnly = value("entity") === "field" || value("data_type") !== "";
  const filtered = query !== "";

  return (
    <div className="page">
      <header className="page__head">
        <h1>Catalogue</h1>
        <p className="page__lede">Find a system, dataset or field to reuse. Text matches names, paths, physical names and descriptions anywhere in the catalogue.</p>
      </header>

      <form className="filters" role="search" aria-label="Filter the catalogue" onSubmit={(e) => e.preventDefault()}>
        <div className="filters__text">
          <TextField label="Name, path or description" type="search" name="q" value={text} onChange={(e) => setText(e.target.value)} maxLength={200} autoComplete="off" placeholder="e.g. customer_id or order.items" />
          <Search aria-hidden size={18} className="filters__icon" />
        </div>
        <SelectField label="Show" value={value("entity")} onChange={(e) => setFilter("entity", e.target.value)}>
          <option value="">Everything</option>
          <option value="system">Systems</option>
          <option value="dataset">Datasets</option>
          <option value="field">Fields</option>
        </SelectField>
        <SelectField label="System kind" value={value("system_kind")} onChange={(e) => setFilter("system_kind", e.target.value)}>
          <option value="">Any</option>
          {SYSTEM_KINDS.map((k) => (
            <option key={k} value={k}>
              {SYSTEM_KIND_LABEL[k]}
            </option>
          ))}
        </SelectField>
        <SelectField label="Dataset kind" value={value("dataset_kind")} onChange={(e) => setFilter("dataset_kind", e.target.value)}>
          <option value="">Any</option>
          {DATASET_KINDS.map((k) => (
            <option key={k} value={k}>
              {DATASET_KIND_LABEL[k]}
            </option>
          ))}
        </SelectField>
        <TextField label="Data type" name="data_type" value={value("data_type")} onChange={(e) => setFilter("data_type", e.target.value)} list="catalogue-data-types" maxLength={64} autoComplete="off" placeholder="Any" />
        <datalist id="catalogue-data-types">
          {types.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
      </form>
      {(value("dataset_kind") || fieldsOnly) && (
        <p className="field__hint">{fieldsOnly ? "A data type applies to fields, so only fields are shown." : "A dataset kind hides systems; their datasets and fields still show."}</p>
      )}

      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}

      <div role="status" aria-live="polite" className="muted">
        {result && (result.hits.length === 0 ? "" : result.truncated ? `Showing the first ${result.hits.length} matches. Add text or a filter to narrow them down.` : `${result.hits.length} ${result.hits.length === 1 ? "match" : "matches"}`)}
      </div>

      {result && result.hits.length === 0 && (
        <div className="empty">
          <p>{filtered ? "Nothing in the catalogue matches. Try fewer words or clear a filter." : "The catalogue is empty. Add a system to start."}</p>
        </div>
      )}

      {result && result.hits.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Catalogue matches</caption>
            <thead>
              <tr>
                <th scope="col">Full path</th>
                <th scope="col">Level</th>
                <th scope="col">Kind or type</th>
                <th scope="col">Description</th>
              </tr>
            </thead>
            <tbody>
              {result.hits.map((h) => (
                <tr key={`${h.entity}-${h.id}`}>
                  <td>
                    <FullPath hit={h} />
                  </td>
                  <td>
                    <span className={`level level--${h.entity}`}>{ENTITY_LABEL[h.entity]}</span>
                  </td>
                  <td>
                    {h.entity === "system" && <SystemKindBadge kind={h.system_kind} />}
                    {h.entity === "dataset" && h.dataset_kind && <DatasetKindBadge kind={h.dataset_kind} />}
                    {h.entity === "field" && <code className="mono-sm">{h.data_type}</code>}
                  </td>
                  <td className="hit__desc">{h.description ?? <span className="muted">None</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** `system › dataset › path`; the last part links to the hit, the parts before it to their pages. */
function FullPath({ hit }: { hit: SearchHit }) {
  const sep = <span aria-hidden className="hit__sep"> › </span>;
  const label = [hit.system_name, hit.dataset_name, hit.path].filter(Boolean).join(" › ");
  return (
    <span className="hit__path" data-testid="hit-path" data-path={label}>
      {hit.entity === "system" ? (
        <Link to={hitUrl(hit)} className="table__link">
          {hit.system_name}
        </Link>
      ) : (
        <Link to={`/systems/${hit.system_id}`} className="hit__parent">
          {hit.system_name}
        </Link>
      )}
      {hit.dataset_name && (
        <>
          {sep}
          {hit.entity === "dataset" ? (
            <Link to={hitUrl(hit)} className="table__link">
              {hit.dataset_name}
            </Link>
          ) : (
            <Link to={`/datasets/${hit.dataset_id}`} className="hit__parent">
              {hit.dataset_name}
            </Link>
          )}
        </>
      )}
      {hit.path && (
        <>
          {sep}
          <Link to={hitUrl(hit)} className="table__link">
            <code>{hit.path}</code>
          </Link>
        </>
      )}
    </span>
  );
}
