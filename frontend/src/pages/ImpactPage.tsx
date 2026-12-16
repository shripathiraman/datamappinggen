import { Activity, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { api, errorText } from "../api/client";
import type { ImpactKind } from "../api/impact";
import type { FlowSummary, GlobalSearchResult, Project, SearchResult } from "../api/types";
import { SelectField, TextField } from "../components/Field";
import { ImpactReport } from "../components/ImpactReport";

const DEBOUNCE_MS = 200;

interface PickerItem {
  entity: ImpactKind;
  id: string;
  label: string;
}

/**
 * US-704 / US-706: Top-level Impact Report hub reachable from the main navigation rail.
 * Lets a tech lead search for any dataset, field, or flow and inspect/export its impact report directly.
 */
export function ImpactPage() {
  const [params, setParams] = useSearchParams();
  const rawKind = params.get("kind");
  const kindParam: ImpactKind | null =
    rawKind === "field" || rawKind === "dataset" || rawKind === "flow" ? rawKind : null;
  const idParam = params.get("id") ?? "";

  const [query, setQuery] = useState("");
  const [entityFilter, setEntityFilter] = useState<"" | ImpactKind>("");
  const [debounced, setDebounced] = useState("");
  const [items, setItems] = useState<PickerItem[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    let current = true;

    async function load() {
      const next: PickerItem[] = [];

      if (entityFilter !== "flow") {
        const qs = new URLSearchParams({ limit: "12" });
        if (entityFilter) {
          qs.append("entity", entityFilter);
        } else {
          qs.append("entity", "dataset");
          qs.append("entity", "field");
        }
        if (debounced) qs.set("q", debounced);
        const res = await api<SearchResult>(`/catalogue/search?${qs.toString()}`);
        for (const h of res.hits) {
          next.push({
            entity: h.entity === "field" ? "field" : "dataset",
            id: h.id,
            label:
              h.entity === "field"
                ? `${h.system_name} › ${h.dataset_name} › ${h.path}`
                : `${h.system_name} › ${h.name}`,
          });
        }
      }

      if (entityFilter === "flow" || (entityFilter === "" && debounced)) {
        if (debounced) {
          const g = await api<GlobalSearchResult>(
            `/search?q=${encodeURIComponent(debounced)}&limit=12`,
          );
          for (const f of g.flows.items) {
            next.push({ entity: "flow", id: f.id, label: `${f.project_name} › ${f.name}` });
          }
        } else {
          const projects = await api<Project[]>("/projects");
          const groups = await Promise.all(
            projects.slice(0, 12).map(async (p) => ({
              project: p,
              flows: await api<FlowSummary[]>(`/projects/${p.id}/flows`),
            })),
          );
          for (const { project, flows } of groups) {
            for (const f of flows) {
              if (next.length >= 12) break;
              next.push({ entity: "flow", id: f.id, label: `${project.name} › ${f.name}` });
            }
          }
        }
      }

      if (!current) return;
      setItems(next.slice(0, 12));
      setSearchError(null);
    }

    load().catch((err: unknown) => current && setSearchError(errorText(err)));
    return () => {
      current = false;
    };
  }, [debounced, entityFilter]);

  function selectItem(item: PickerItem) {
    setParams({ kind: item.entity, id: item.id });
  }

  return (
    <div className="page">
      <header className="page__head">
        <h1>Impact report</h1>
        <p className="page__lede">
          Pick a dataset, field, or flow to see every affected project, flow, hop, mapping and transform rule before making a change.
        </p>
      </header>

      <section className="panel stack stack--tight" aria-label="Choose a dataset, field, or flow">
        <div className="impact-picker__controls">
          <div className="filters__text">
            <TextField
              label="Filter datasets, fields, or flows"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="e.g. customer_id, Customers, or Order sync"
              autoComplete="off"
              maxLength={200}
            />
            <Search aria-hidden size={18} className="filters__icon" />
          </div>
          <SelectField
            label="Show"
            value={entityFilter}
            onChange={(e) => setEntityFilter(e.target.value as "" | ImpactKind)}
          >
            <option value="">Datasets, Fields &amp; Flows</option>
            <option value="dataset">Datasets</option>
            <option value="field">Fields</option>
            <option value="flow">Flows</option>
          </SelectField>
        </div>

        {searchError && (
          <p className="alert alert--error" role="alert">
            {searchError}
          </p>
        )}

        {items && items.length === 0 && (
          <p className="muted">No datasets, fields, or flows matched “{debounced}”.</p>
        )}

        {items && items.length > 0 && (
          <ul className="impact-picker__list" aria-label="Datasets, fields, and flows">
            {items.map((item) => {
              const selected = idParam === item.id && kindParam === item.entity;
              const badgeLabel =
                item.entity === "field" ? "Field" : item.entity === "dataset" ? "Dataset" : "Flow";
              return (
                <li key={`${item.entity}:${item.id}`}>
                  <button
                    type="button"
                    className={selected ? "impact-picker__item impact-picker__item--active" : "impact-picker__item"}
                    aria-pressed={selected}
                    onClick={() => selectItem(item)}
                  >
                    <span className="impact-picker__label">{item.label}</span>
                    <span className="badge">{badgeLabel}</span>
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
          <p>Select a dataset, field, or flow above to generate its impact report.</p>
        </div>
      )}
    </div>
  );
}
