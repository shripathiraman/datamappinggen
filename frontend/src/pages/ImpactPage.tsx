import { Activity, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { api, errorText } from "../api/client";
import type { SearchHit, SearchResult } from "../api/types";
import { SelectField, TextField } from "../components/Field";
import { ImpactReport } from "../components/ImpactReport";

const DEBOUNCE_MS = 200;

/**
 * US-704: Top-level Impact Report hub reachable from the main navigation rail.
 * Lets a tech lead search for any dataset or field and inspect/export its impact report directly.
 */
export function ImpactPage() {
  const [params, setParams] = useSearchParams();
  const kindParam = params.get("kind") === "field" ? "field" : params.get("kind") === "dataset" ? "dataset" : null;
  const idParam = params.get("id") ?? "";

  const [query, setQuery] = useState("");
  const [entityFilter, setEntityFilter] = useState<"" | "dataset" | "field">("");
  const [debounced, setDebounced] = useState("");
  const [result, setResult] = useState<SearchResult | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    let current = true;
    const qs = new URLSearchParams({ limit: "12" });
    if (entityFilter) {
      qs.append("entity", entityFilter);
    } else {
      qs.append("entity", "dataset");
      qs.append("entity", "field");
    }
    if (debounced) qs.set("q", debounced);

    api<SearchResult>(`/catalogue/search?${qs.toString()}`).then(
      (res) => {
        if (!current) return;
        setResult(res);
        setSearchError(null);
      },
      (err: unknown) => current && setSearchError(errorText(err)),
    );
    return () => {
      current = false;
    };
  }, [debounced, entityFilter]);

  function selectHit(hit: SearchHit) {
    const kind = hit.entity === "field" ? "field" : "dataset";
    setParams({ kind, id: hit.id });
  }

  return (
    <div className="page">
      <header className="page__head">
        <h1>Impact report</h1>
        <p className="page__lede">
          Pick a dataset or field to see every affected project, flow, hop, mapping and transform rule before making a change.
        </p>
      </header>

      <section className="panel stack stack--tight" aria-label="Choose a dataset or field">
        <div className="impact-picker__controls">
          <div className="filters__text">
            <TextField
              label="Filter datasets or fields"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="e.g. customer_id or Customers"
              autoComplete="off"
              maxLength={200}
            />
            <Search aria-hidden size={18} className="filters__icon" />
          </div>
          <SelectField
            label="Show"
            value={entityFilter}
            onChange={(e) => setEntityFilter(e.target.value as "" | "dataset" | "field")}
          >
            <option value="">Datasets &amp; Fields</option>
            <option value="dataset">Datasets</option>
            <option value="field">Fields</option>
          </SelectField>
        </div>

        {searchError && (
          <p className="alert alert--error" role="alert">
            {searchError}
          </p>
        )}

        {result && result.hits.length === 0 && (
          <p className="muted">No datasets or fields matched “{debounced}”.</p>
        )}

        {result && result.hits.length > 0 && (
          <ul className="impact-picker__list" aria-label="Datasets and fields">
            {result.hits.map((h) => {
              const selected = idParam === h.id && kindParam === h.entity;
              const label =
                h.entity === "field"
                  ? `${h.system_name} › ${h.dataset_name} › ${h.path}`
                  : `${h.system_name} › ${h.name}`;
              return (
                <li key={`${h.entity}:${h.id}`}>
                  <button
                    type="button"
                    className={selected ? "impact-picker__item impact-picker__item--active" : "impact-picker__item"}
                    aria-pressed={selected}
                    onClick={() => selectHit(h)}
                  >
                    <span className="impact-picker__label">{label}</span>
                    <span className="badge">{h.entity === "field" ? "Field" : "Dataset"}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {kindParam && idParam ? (
        <ImpactReport key={`${kindParam}:${idParam}`} kind={kindParam} id={idParam} showFullPageLink />
      ) : (
        <div className="empty">
          <Activity aria-hidden size={22} />
          <p>Select a dataset or field above to generate its impact report.</p>
        </div>
      )}
    </div>
  );
}
