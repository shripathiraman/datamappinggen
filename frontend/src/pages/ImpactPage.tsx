import { Activity, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { api, errorText } from "../api/client";
import type { ImpactKind } from "../api/impact";
import type { FlowSummary, GlobalSearchResult, Project, SearchResult } from "../api/types";
import { SelectField, TextField } from "../components/Field";
import { ImpactReport } from "../components/ImpactReport";

const DEBOUNCE_MS = 200;
const PICKER_LIMIT = 12;

interface PickerItem {
  entity: ImpactKind;
  id: string;
  label: string;
}

function toPickerItem(h: SearchResult["hits"][number]): PickerItem {
  return {
    entity: h.entity === "field" ? "field" : "dataset",
    id: h.id,
    label:
      h.entity === "field"
        ? `${h.system_name} › ${h.dataset_name} › ${h.path}`
        : `${h.system_name} › ${h.name}`,
  };
}

function balanceGroups(groups: PickerItem[][], limit: number): { items: PickerItem[]; truncated: boolean } {
  const result: PickerItem[] = [];
  const cursors = groups.map(() => 0);
  while (result.length < limit) {
    let added = false;
    for (let g = 0; g < groups.length && result.length < limit; g++) {
      const group = groups[g];
      const cursor = cursors[g] ?? 0;
      const item = group?.[cursor];
      if (item) {
        result.push(item);
        cursors[g] = cursor + 1;
        added = true;
      }
    }
    if (!added) break;
  }
  const hasLeftover = groups.some((grp, idx) => (cursors[idx] ?? 0) < grp.length);
  return { items: result, truncated: hasLeftover };
}

async function fetchFlowItems(debounced: string, limit: number): Promise<{ items: PickerItem[]; truncated: boolean }> {
  if (debounced) {
    const g = await api<GlobalSearchResult>(`/search?q=${encodeURIComponent(debounced)}&limit=${limit}`);
    return {
      items: g.flows.items.slice(0, limit).map((f) => ({
        entity: "flow" as const,
        id: f.id,
        label: `${f.project_name} › ${f.name}`,
      })),
      truncated: g.flows.truncated,
    };
  }
  const projects = await api<Project[]>("/projects");
  const groups = await Promise.all(
    projects.slice(0, limit).map(async (p) => ({
      project: p,
      flows: await api<FlowSummary[]>(`/projects/${p.id}/flows`),
    })),
  );
  const items: PickerItem[] = [];
  let truncated = projects.length > limit;
  for (const { project, flows } of groups) {
    for (const f of flows) {
      if (items.length >= limit) {
        truncated = true;
        break;
      }
      items.push({ entity: "flow", id: f.id, label: `${project.name} › ${f.name}` });
    }
    if (truncated) break;
  }
  return { items, truncated };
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
  const [truncated, setTruncated] = useState(false);
  const [loadedKey, setLoadedKey] = useState("");
  const [searchError, setSearchError] = useState<string | null>(null);
  const [pickerExpanded, setPickerExpanded] = useState(!(kindParam && idParam));
  const reqKey = `${debounced}:${entityFilter}`;
  const fetching = loadedKey !== reqKey;

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    let current = true;

    async function load() {
      if (entityFilter === "dataset" || entityFilter === "field") {
        const qs = new URLSearchParams({ limit: String(PICKER_LIMIT), entity: entityFilter });
        if (debounced) qs.set("q", debounced);
        const res = await api<SearchResult>(`/catalogue/search?${qs.toString()}`);
        if (!current) return;
        setItems(res.hits.slice(0, PICKER_LIMIT).map(toPickerItem));
        setTruncated(res.truncated);
        setSearchError(null);
        return;
      }

      if (entityFilter === "flow") {
        const flowRes = await fetchFlowItems(debounced, PICKER_LIMIT);
        if (!current) return;
        setItems(flowRes.items);
        setTruncated(flowRes.truncated);
        setSearchError(null);
        return;
      }

      // Balanced fetch across datasets, fields, and flows so no single kind starves the others.
      const dsQs = new URLSearchParams({ limit: String(PICKER_LIMIT), entity: "dataset" });
      const fldQs = new URLSearchParams({ limit: String(PICKER_LIMIT), entity: "field" });
      if (debounced) {
        dsQs.set("q", debounced);
        fldQs.set("q", debounced);
      }
      const [dsRes, fldRes, flowRes] = await Promise.all([
        api<SearchResult>(`/catalogue/search?${dsQs.toString()}`),
        api<SearchResult>(`/catalogue/search?${fldQs.toString()}`),
        fetchFlowItems(debounced, PICKER_LIMIT),
      ]);
      if (!current) return;
      const balanced = balanceGroups(
        [dsRes.hits.map(toPickerItem), fldRes.hits.map(toPickerItem), flowRes.items],
        PICKER_LIMIT,
      );
      setItems(balanced.items);
      setTruncated(balanced.truncated || dsRes.truncated || fldRes.truncated || flowRes.truncated);
      setSearchError(null);
    }

    load()
      .catch((err: unknown) => {
        if (current) setSearchError(errorText(err));
      })
      .finally(() => {
        if (current) setLoadedKey(reqKey);
      });
    return () => {
      current = false;
    };
  }, [debounced, entityFilter, reqKey]);

  function selectItem(item: PickerItem) {
    setParams({ kind: item.entity, id: item.id });
    setPickerExpanded(false);
  }

  const hasTarget = Boolean(kindParam && idParam);
  const showPicker = !hasTarget || pickerExpanded;
  const selectedItem = hasTarget
    ? items?.find((i) => i.entity === kindParam && i.id === idParam)
    : undefined;

  return (
    <div className="page">
      <header className="page__head">
        <h1>Impact report</h1>
        <p className="page__lede">
          Pick a dataset, field, or flow to see every affected project, flow, hop, mapping and transform rule before making a change.
        </p>
      </header>

      <section className="panel stack stack--tight" aria-label="Choose a dataset, field, or flow">
        {!showPicker && hasTarget ? (
          <div className="impact-picker__collapsed">
            <div className="impact__subject">
              <span className="badge">
                {kindParam === "field" ? "Field" : kindParam === "dataset" ? "Dataset" : "Flow"}
              </span>
              <span className="impact-picker__label">
                {selectedItem ? selectedItem.label : "Target selected"}
              </span>
            </div>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => setPickerExpanded(true)}
            >
              Change target
            </button>
          </div>
        ) : (
          <>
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

            {(fetching || query.trim() !== debounced) && (
              <p className="muted" role="status" style={{ margin: 0, fontSize: "var(--step--1)" }}>
                Searching…
              </p>
            )}

            {searchError && (
              <p className="alert alert--error" role="alert">
                {searchError}
              </p>
            )}

            {!fetching && items && items.length === 0 && (
              <p className="muted">No datasets, fields, or flows matched “{debounced}”.</p>
            )}

            {items && items.length > 0 && (
              <>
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
                {truncated && (
                  <p className="muted" style={{ margin: 0, fontSize: "var(--step--1)" }}>
                    Showing top {PICKER_LIMIT} matches — refine your search or filter by kind.
                  </p>
                )}
              </>
            )}

            {hasTarget && (
              <div>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  onClick={() => setPickerExpanded(false)}
                >
                  Done
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {kindParam && idParam ? (
        <ImpactReport key={`${kindParam}:${idParam}`} kind={kindParam} id={idParam} showFullPageLink showSubjectHeader />
      ) : (
        <div className="empty">
          <Activity aria-hidden size={22} />
          <p>Select a dataset, field, or flow above to generate its impact report.</p>
        </div>
      )}
    </div>
  );
}
