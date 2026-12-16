import { List, Network, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { api, errorText } from "../api/client";
import {
  DATASET_KIND_LABEL,
  DATASET_KINDS,
  SYSTEM_KIND_LABEL,
  SYSTEM_KINDS,
  type CatalogueTreeResult,
  type FieldUsage,
  type SearchEntity,
  type SearchHit,
  type SearchResult,
  type TreeDataset,
  type TreeSystem,
} from "../api/types";
import { CatalogueSideInspector } from "../components/CatalogueSideInspector";
import {
  CatalogueTree,
  collectExpandableKeys,
  collectMatchedAncestorKeys,
  datasetKey,
  fieldKey,
  systemKey,
  type SelectedNode,
} from "../components/CatalogueTree";
import { SelectField, TextField } from "../components/Field";
import { DatasetKindBadge } from "./SystemDetailPage";
import { SystemKindBadge } from "./SystemsPage";

const ENTITY_LABEL: Record<SearchEntity, string> = { system: "System", dataset: "Dataset", field: "Field" };
const FILTERS = ["q", "entity", "system_kind", "dataset_kind", "data_type"] as const;
type Filter = (typeof FILTERS)[number];
const DEBOUNCE_MS = 250;
const TREE_STATE_KEY = "dmg.catalogue.treeState";

interface SavedTreeState {
  query: string;
  expandedIds: string[];
  selectedKey: string | null;
}

function readSavedTreeState(query: string): SavedTreeState | null {
  try {
    const raw = sessionStorage.getItem(TREE_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedTreeState>;
    if (parsed.query !== query || !Array.isArray(parsed.expandedIds)) return null;
    return {
      query,
      expandedIds: parsed.expandedIds.filter((x): x is string => typeof x === "string"),
      selectedKey: typeof parsed.selectedKey === "string" ? parsed.selectedKey : null,
    };
  } catch {
    return null;
  }
}

function writeSavedTreeState(state: SavedTreeState) {
  try {
    sessionStorage.setItem(TREE_STATE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function findNodeByKey(systems: TreeSystem[], key: string | null): SelectedNode | null {
  if (!key) return null;
  for (const s of systems) {
    if (systemKey(s.id) === key) return { kind: "system", key, system: s };
    for (const d of s.datasets) {
      if (datasetKey(d.id) === key) return { kind: "dataset", key, system: s, dataset: d };
      for (const f of d.fields) {
        if (fieldKey(f.id) === key) return { kind: "field", key, system: s, dataset: d, field: f };
      }
    }
  }
  return null;
}

/** Where a hit opens: the system page, the dataset page, or the dataset page with the field open. */
function hitUrl(h: SearchHit): string {
  if (h.entity === "system") return `/systems/${h.id}`;
  if (h.entity === "dataset") return `/datasets/${h.id}`;
  return `/datasets/${h.dataset_id}?field=${h.id}`;
}

function findNodeInTree(systems: TreeSystem[], selected: SelectedNode | null): SelectedNode | null {
  if (!selected) return null;
  for (const s of systems) {
    if (selected.kind === "system" && s.id === selected.system.id) {
      return { kind: "system", key: systemKey(s.id), system: s };
    }
    for (const d of s.datasets) {
      if (selected.kind === "dataset" && d.id === selected.dataset.id) {
        return { kind: "dataset", key: datasetKey(d.id), system: s, dataset: d };
      }
      if (selected.kind === "field") {
        const f = d.fields.find((x) => x.id === selected.field.id);
        if (f) return { kind: "field", key: selected.key, system: s, dataset: d, field: f };
      }
    }
  }
  return null;
}

/**
 * US-206 & US-207: explore systems, datasets and nested fields in a collapsible Tree view with a
 * Side Inspector, or switch to the classic flat List view. Filters and view stay synced in the URL.
 */
export function CataloguePage() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const fromCatalogue = `${location.pathname}${location.search}`;
  const value = (k: Filter) => params.get(k) ?? "";
  const viewMode: "tree" | "list" = params.get("view") === "list" ? "list" : "tree";

  // The text box updates at once; the request waits until typing pauses.
  const [text, setText] = useState(value("q"));
  const [treeResult, setTreeResult] = useState<CatalogueTreeResult | null>(null);
  const [listResult, setListResult] = useState<SearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [types, setTypes] = useState<string[]>([]);

  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [selected, setSelected] = useState<SelectedNode | null>(null);
  const [usageCache, setUsageCache] = useState<Map<string, FieldUsage[]>>(() => new Map());

  const query = FILTERS.filter((k) => params.get(k))
    .map((k) => `${k}=${encodeURIComponent(params.get(k) ?? "")}`)
    .join("&");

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

  function setView(nextView: "tree" | "list") {
    const next = new URLSearchParams(latest.current);
    if (nextView === "list") next.set("view", "list");
    else next.delete("view");
    latest.current = next;
    setParams(next, { replace: true });
  }

  function clearAllFilters() {
    const next = new URLSearchParams(latest.current);
    for (const k of FILTERS) next.delete(k);
    latest.current = next;
    setText("");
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
    let current = true;
    if (viewMode === "tree") {
      api<CatalogueTreeResult>(`/catalogue/tree${query ? `?${query}` : ""}`).then(
        (r) => {
          if (!current) return;
          setTreeResult(r);
          setError(null);
          const saved = readSavedTreeState(query);
          if (saved) {
            setExpandedIds(new Set(saved.expandedIds));
            setSelected((prev) => findNodeInTree(r.systems, prev) ?? findNodeByKey(r.systems, saved.selectedKey));
          } else {
            if (r.filtered) {
              setExpandedIds(collectMatchedAncestorKeys(r.systems));
            } else {
              setExpandedIds(new Set());
            }
            setSelected((prev) => findNodeInTree(r.systems, prev));
          }
        },
        (e) => {
          if (!current) return;
          setError(errorText(e));
        },
      );
    } else {
      api<SearchResult>(`/catalogue/search${query ? `?${query}` : ""}`).then(
        (r) => {
          if (!current) return;
          setListResult(r);
          setError(null);
        },
        (e) => {
          if (!current) return;
          setError(errorText(e));
        },
      );
    }
    return () => {
      current = false;
    };
  }, [query, viewMode]);

  // Persist expanded branches and selected inspector node for the active filter query (US-208).
  useEffect(() => {
    if (viewMode !== "tree" || !treeResult) return;
    writeSavedTreeState({
      query,
      expandedIds: Array.from(expandedIds),
      selectedKey: selected?.key ?? null,
    });
  }, [viewMode, treeResult, query, expandedIds, selected]);

  useEffect(() => {
    api<string[]>("/catalogue/data-types").then(setTypes, () => setTypes([]));
  }, []);

  // Escape dismisses the Side Inspector (when no modal <dialog> is open).
  useEffect(() => {
    if (!selected) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) {
        setSelected(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selected]);

  const handleToggleExpand = useCallback((key: string, force?: boolean) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      const shouldExpand = force ?? !next.has(key);
      if (shouldExpand) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  const handleCacheUsage = useCallback((key: string, data: FieldUsage[]) => {
    setUsageCache((prev) => {
      const next = new Map(prev);
      next.set(key, data);
      return next;
    });
  }, []);

  const handleSelectSystem = useCallback((sys: TreeSystem) => {
    setSelected({ kind: "system", key: systemKey(sys.id), system: sys });
  }, []);

  const handleSelectDataset = useCallback((sys: TreeSystem, ds: TreeDataset) => {
    setSelected({ kind: "dataset", key: datasetKey(ds.id), system: sys, dataset: ds });
  }, []);

  const treeCounts = useMemo(() => {
    if (!treeResult) return null;
    let datasets = 0;
    let fields = 0;
    let matches = 0;
    for (const s of treeResult.systems) {
      if (s.matched) matches += 1;
      datasets += s.datasets.length;
      for (const d of s.datasets) {
        if (d.matched) matches += 1;
        fields += d.fields.length;
        for (const f of d.fields) {
          if (f.matched) matches += 1;
        }
      }
    }
    return { systems: treeResult.systems.length, datasets, fields, matches };
  }, [treeResult]);

  const allExpandableKeys = useMemo(
    () => (treeResult ? collectExpandableKeys(treeResult.systems) : new Set<string>()),
    [treeResult],
  );

  const fieldsOnly = value("entity") === "field" || value("data_type") !== "";
  const filtered = query !== "";

  return (
    <div className="page">
      <header className="page__head">
        <h1>Catalogue</h1>
        <p className="page__lede">
          Explore systems, datasets and fields in a collapsible hierarchy, or switch to a flat list. Text matches names, paths, physical names and descriptions anywhere in the catalogue.
        </p>
      </header>

      <form className="filters" role="search" aria-label="Filter the catalogue" onSubmit={(e) => e.preventDefault()}>
        <div className="filters__text">
          <TextField
            label="Name, path or description"
            type="search"
            name="q"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={200}
            autoComplete="off"
            placeholder="e.g. customer_id or order.items"
          />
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
        <TextField
          label="Data type"
          name="data_type"
          value={value("data_type")}
          onChange={(e) => setFilter("data_type", e.target.value)}
          list="catalogue-data-types"
          maxLength={64}
          autoComplete="off"
          placeholder="Any"
        />
        <datalist id="catalogue-data-types">
          {types.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
      </form>
      {(value("dataset_kind") || fieldsOnly) && (
        <p className="field__hint">
          {viewMode === "tree"
            ? fieldsOnly
              ? "A data type applies to fields; matching fields are shown with their ancestor systems and datasets for context."
              : "A dataset kind filters datasets and fields; ancestor systems are shown for context."
            : fieldsOnly
              ? "A data type applies to fields, so only fields are shown."
              : "A dataset kind hides systems; their datasets and fields still show."}
        </p>
      )}

      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}

      <div className="cat-toolbar">
        <div role="status" aria-live="polite" className="cat-toolbar__status muted num">
          {viewMode === "tree" && treeCounts && (
            <>
              {treeResult?.filtered
                ? `${treeCounts.matches} ${treeCounts.matches === 1 ? "match" : "matches"} across ${treeCounts.systems} ${treeCounts.systems === 1 ? "system" : "systems"}`
                : `${treeCounts.systems} ${treeCounts.systems === 1 ? "system" : "systems"} · ${treeCounts.datasets} ${treeCounts.datasets === 1 ? "dataset" : "datasets"} · ${treeCounts.fields} ${treeCounts.fields === 1 ? "field" : "fields"}`}
            </>
          )}
          {viewMode === "list" &&
            listResult &&
            (listResult.hits.length === 0
              ? ""
              : listResult.truncated
                ? `Showing the first ${listResult.hits.length} matches. Add text or a filter to narrow them down.`
                : `${listResult.hits.length} ${listResult.hits.length === 1 ? "match" : "matches"}`)}
          {!error && ((viewMode === "tree" && !treeCounts) || (viewMode === "list" && !listResult)) ? "Loading catalogue…" : null}
        </div>

        <div className="cat-toolbar__controls">
          {filtered && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={clearAllFilters}>
              Clear filters
            </button>
          )}
          {viewMode === "tree" && (
            <>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                disabled={allExpandableKeys.size === 0 || expandedIds.size >= allExpandableKeys.size}
                onClick={() => setExpandedIds(new Set(allExpandableKeys))}
              >
                Expand all
              </button>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                disabled={expandedIds.size === 0}
                onClick={() => setExpandedIds(new Set())}
              >
                Collapse all
              </button>
            </>
          )}
          <div className="cat-segmented" role="group" aria-label="Catalogue view">
            <button
              type="button"
              className={`cat-segmented__btn${viewMode === "tree" ? " is-active" : ""}`}
              aria-pressed={viewMode === "tree"}
              onClick={() => setView("tree")}
            >
              <Network aria-hidden size={15} />
              Tree
            </button>
            <button
              type="button"
              className={`cat-segmented__btn${viewMode === "list" ? " is-active" : ""}`}
              aria-pressed={viewMode === "list"}
              onClick={() => setView("list")}
            >
              <List aria-hidden size={15} />
              List
            </button>
          </div>
        </div>
      </div>

      {viewMode === "tree" && treeResult && treeResult.systems.length === 0 && (
        <div className="empty">
          <p>{filtered ? "Nothing in the catalogue matches. Try fewer words or clear a filter." : "The catalogue is empty. Add a system to start."}</p>
          {filtered && (
            <button type="button" className="btn btn--secondary btn--sm" onClick={clearAllFilters}>
              Clear filters
            </button>
          )}
        </div>
      )}

      {viewMode === "tree" && treeResult && treeResult.systems.length > 0 && (
        <div className={`cat-workspace${selected ? " cat-workspace--with-inspector" : ""}`}>
          <div className="cat-tree-pane">
            <CatalogueTree
              systems={treeResult.systems}
              filtered={treeResult.filtered}
              query={value("q")}
              expandedIds={expandedIds}
              selectedKey={selected?.key ?? null}
              onToggleExpand={handleToggleExpand}
              onSelect={setSelected}
            />
          </div>
          {selected && (
            <CatalogueSideInspector
              selected={selected}
              onSelectSystem={handleSelectSystem}
              onSelectDataset={handleSelectDataset}
              onClose={() => setSelected(null)}
              usageCache={usageCache}
              onCacheUsage={handleCacheUsage}
            />
          )}
        </div>
      )}

      {viewMode === "list" && listResult && listResult.hits.length === 0 && (
        <div className="empty">
          <p>{filtered ? "Nothing in the catalogue matches. Try fewer words or clear a filter." : "The catalogue is empty. Add a system to start."}</p>
          {filtered && (
            <button type="button" className="btn btn--secondary btn--sm" onClick={clearAllFilters}>
              Clear filters
            </button>
          )}
        </div>
      )}

      {viewMode === "list" && listResult && listResult.hits.length > 0 && (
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
              {listResult.hits.map((h) => (
                <tr key={`${h.entity}-${h.id}`}>
                  <td>
                    <FullPath hit={h} fromCatalogue={fromCatalogue} />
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
function FullPath({ hit, fromCatalogue }: { hit: SearchHit; fromCatalogue: string }) {
  const sep = <span aria-hidden className="hit__sep"> › </span>;
  const label = [hit.system_name, hit.dataset_name, hit.path].filter(Boolean).join(" › ");
  const linkState = { fromCatalogue };
  return (
    <span className="hit__path" data-testid="hit-path" data-path={label}>
      {hit.entity === "system" ? (
        <Link to={hitUrl(hit)} state={linkState} className="table__link">
          {hit.system_name}
        </Link>
      ) : (
        <Link to={`/systems/${hit.system_id}`} state={linkState} className="hit__parent">
          {hit.system_name}
        </Link>
      )}
      {hit.dataset_name && (
        <>
          {sep}
          {hit.entity === "dataset" ? (
            <Link to={hitUrl(hit)} state={linkState} className="table__link">
              {hit.dataset_name}
            </Link>
          ) : (
            <Link to={`/datasets/${hit.dataset_id}`} state={linkState} className="hit__parent">
              {hit.dataset_name}
            </Link>
          )}
        </>
      )}
      {hit.path && (
        <>
          {sep}
          <Link to={hitUrl(hit)} state={linkState} className="table__link">
            <code>{hit.path}</code>
          </Link>
        </>
      )}
    </span>
  );
}
