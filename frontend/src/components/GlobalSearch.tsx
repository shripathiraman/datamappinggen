import { ArrowRight, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { errorText } from "../api/client";
import { fetchGlobalSearch, MAPPING_HIT_LABEL, mappingHitUrl, totalSearchHits } from "../api/search";
import type { GlobalSearchResult } from "../api/types";
import { DATASET_KIND_LABEL, SYSTEM_KIND_LABEL } from "../api/types";
import { MappingHitTitle } from "./MappingHitTitle";
import { SearchStatus } from "./SearchStatus";

const DROPDOWN_LIMIT = 5;
const DEBOUNCE_MS = 200;

/**
 * US-701: Persistent top-bar search box across systems, datasets, fields, flows and mapping texts.
 * Ctrl+K / Cmd+K focuses the input; Enter opens the full /search results page.
 */
export function GlobalSearch() {
  const navigate = useNavigate();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ q: string; result: GlobalSearchResult | null; error: string | null }>({
    q: "",
    result: null,
    error: null,
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        setOpen(true);
      } else if (e.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, []);

  const trimmed = query.trim();

  useEffect(() => {
    if (!trimmed) return;
    let current = true;
    const timer = setTimeout(() => {
      fetchGlobalSearch(trimmed, DROPDOWN_LIMIT).then(
        (res) => current && setState({ q: trimmed, result: res, error: null }),
        (err: unknown) => current && setState({ q: trimmed, result: null, error: errorText(err) }),
      );
    }, DEBOUNCE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [trimmed]);

  const showDropdown = open && trimmed.length > 0;
  const activeResult = trimmed && state.q === trimmed ? state.result : null;
  const activeError = trimmed && state.q === trimmed ? state.error : null;
  const loading = Boolean(trimmed) && state.q !== trimmed;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!trimmed) return;
    setOpen(false);
    void navigate(`/search?q=${encodeURIComponent(trimmed)}`);
  }

  return (
    <div
      className="global-search"
      ref={rootRef}
      onKeyDown={(e) => {
        if (e.key === "Escape" && showDropdown) e.preventDefault(); // closes only the results
      }}
    >
      <form className="global-search__form" role="search" aria-label="Global search" onSubmit={handleSubmit}>
        <Search aria-hidden size={16} className="global-search__icon" />
        <input
          ref={inputRef}
          type="search"
          className="global-search__input"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => {
            if (trimmed) setOpen(true);
          }}
          placeholder="Search systems, datasets, fields, flows, rules…"
          aria-label="Global search"
          autoComplete="off"
          maxLength={200}
        />
        {query ? (
          <button
            type="button"
            className="global-search__clear"
            aria-label="Clear search"
            onClick={() => {
              setQuery("");
              inputRef.current?.focus();
            }}
          >
            <X aria-hidden size={14} />
          </button>
        ) : (
          <kbd className="global-search__kbd" aria-hidden>
            Ctrl+K
          </kbd>
        )}
      </form>

      <SearchStatus loading={showDropdown && loading} result={showDropdown ? activeResult : null} error={showDropdown ? activeError : null} />
      {showDropdown && (
        <div className="global-search__dropdown" role="region" aria-label="Search results">
          {loading && <p className="global-search__status">Searching…</p>}
          {activeError && <p className="global-search__status global-search__status--error">{activeError}</p>}
          {activeResult && totalSearchHits(activeResult) === 0 && (
            <p className="global-search__status">No matches for “{trimmed}”.</p>
          )}
          {activeResult && totalSearchHits(activeResult) > 0 && (
            <div className="global-search__groups">
              {activeResult.systems.items.length > 0 && (
                <section className="global-search__group" aria-label="Systems">
                  <h3 className="global-search__group-title">Systems</h3>
                  <ul className="global-search__list">
                    {activeResult.systems.items.map((s) => (
                      <li key={s.id}>
                        <Link to={`/systems/${s.id}`} className="global-search__item" onClick={() => setOpen(false)}>
                          <span className="global-search__item-main">{s.name}</span>
                          <span className="badge">{SYSTEM_KIND_LABEL[s.kind]}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {activeResult.datasets.items.length > 0 && (
                <section className="global-search__group" aria-label="Datasets">
                  <h3 className="global-search__group-title">Datasets</h3>
                  <ul className="global-search__list">
                    {activeResult.datasets.items.map((d) => (
                      <li key={d.id}>
                        <Link to={`/datasets/${d.id}`} className="global-search__item" onClick={() => setOpen(false)}>
                          <span className="global-search__item-main">
                            {d.system_name} › {d.name}
                          </span>
                          <span className="badge">{DATASET_KIND_LABEL[d.kind]}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {activeResult.fields.items.length > 0 && (
                <section className="global-search__group" aria-label="Fields">
                  <h3 className="global-search__group-title">Fields</h3>
                  <ul className="global-search__list">
                    {activeResult.fields.items.map((f) => (
                      <li key={f.id}>
                        <Link
                          to={`/datasets/${f.dataset_id}?field=${f.id}`}
                          className="global-search__item"
                          onClick={() => setOpen(false)}
                        >
                          <span className="global-search__item-main">
                            {f.system_name} › {f.dataset_name} › <code>{f.path}</code>{" "}
                            {f.business_name && <span className="business-name">{f.business_name}</span>}
                          </span>
                          <span className="global-search__meta">{f.data_type}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {activeResult.flows.items.length > 0 && (
                <section className="global-search__group" aria-label="Flows">
                  <h3 className="global-search__group-title">Flows</h3>
                  <ul className="global-search__list">
                    {activeResult.flows.items.map((fl) => (
                      <li key={fl.id}>
                        <Link to={`/flows/${fl.id}`} className="global-search__item" onClick={() => setOpen(false)}>
                          <span className="global-search__item-main">
                            {fl.project_name} › {fl.name}
                          </span>
                          <span className="badge">{fl.status}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {activeResult.mappings.items.length > 0 && (
                <section className="global-search__group" aria-label="Mappings">
                  <h3 className="global-search__group-title">Mappings</h3>
                  <ul className="global-search__list">
                    {activeResult.mappings.items.map((m) => (
                      <li key={`${m.kind}:${m.id}`}>
                        <Link to={mappingHitUrl(m)} className="global-search__item" onClick={() => setOpen(false)}>
                          <span className="global-search__item-main">
                            <MappingHitTitle hit={m} />
                            <span className="global-search__snippet">{m.snippet}</span>
                          </span>
                          <span className="badge">{MAPPING_HIT_LABEL[m.kind]}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}
          <div className="global-search__footer">
            <Link
              to={`/search?q=${encodeURIComponent(trimmed)}`}
              className="global-search__all"
              onClick={() => setOpen(false)}
            >
              See all results for “{trimmed}” <ArrowRight aria-hidden size={14} />
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
