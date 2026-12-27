import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { errorText } from "../api/client";
import { fetchGlobalSearch, MAPPING_HIT_LABEL, mappingHitUrl, totalSearchHits } from "../api/search";
import { DATASET_KIND_LABEL, SYSTEM_KIND_LABEL, type GlobalSearchResult } from "../api/types";
import { TextField } from "../components/Field";
import { MappingHitTitle } from "../components/MappingHitTitle";
import { SearchStatus } from "../components/SearchStatus";
import { usePageTitle } from "../components/usePageTitle";

const PAGE_LIMIT = 25;

/**
 * US-701: Full grouped search results page across systems, datasets, fields, flows and mapping texts.
 */
export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const qParam = (params.get("q") ?? "").trim();
  const [prevParam, setPrevParam] = useState(qParam);
  const [text, setText] = useState(qParam);
  if (qParam !== prevParam) {
    setPrevParam(qParam);
    setText(qParam);
  }
  const [state, setState] = useState<{ q: string; result: GlobalSearchResult | null; error: string | null }>({
    q: "",
    result: null,
    error: null,
  });

  useEffect(() => {
    if (!qParam) return;
    let current = true;
    fetchGlobalSearch(qParam, PAGE_LIMIT).then(
      (res) => current && setState({ q: qParam, result: res, error: null }),
      (err: unknown) => current && setState({ q: qParam, result: null, error: errorText(err) }),
    );
    return () => {
      current = false;
    };
  }, [qParam]);

  const result = qParam && state.q === qParam ? state.result : null;
  const error = qParam && state.q === qParam ? state.error : null;
  const loading = Boolean(qParam) && state.q !== qParam;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = text.trim();
    if (trimmed) setParams({ q: trimmed });
    else setParams({});
  }

  usePageTitle(qParam ? `Search: ${qParam}` : "Search");

  return (
    <div className="page">
      <header className="page__head">
        <h1>Search</h1>
        <p className="page__lede">
          Find systems, datasets, fields and flows by name, path or description, and mappings by their rule, notes or open questions.
        </p>
      </header>

      <form className="search-page__form" role="search" aria-label="Search workspace" onSubmit={handleSubmit}>
        <div className="filters__text search-page__input-wrap">
          <TextField
            label="Search workspace"
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Search systems, datasets, fields, flows, rules…"
            maxLength={200}
            autoComplete="off"
          />
          <Search aria-hidden size={18} className="filters__icon" />
        </div>
        <button type="submit" className="btn btn--primary">
          Search
        </button>
      </form>

      <SearchStatus loading={loading} result={result} />
      {error && (
        <div className="alert alert--danger" role="alert">
          {error}
        </div>
      )}

      {!qParam && <p className="empty">Enter a keyword above to search across the workspace.</p>}
      {loading && <p className="empty">Searching…</p>}

      {result && totalSearchHits(result) === 0 && (
        <p className="empty">Nothing matched “{qParam}”.</p>
      )}

      {result && totalSearchHits(result) > 0 && (
        <div className="search-page__groups">
          {result.systems.items.length > 0 && (
            <section className="panel" aria-label="Systems">
              <div className="search-page__group-head">
                <h2 className="section-title">Systems ({result.systems.items.length})</h2>
                {result.systems.truncated && (
                  <span className="search-page__truncated">Showing top {PAGE_LIMIT} — refine query to narrow</span>
                )}
              </div>
              <ul className="search-page__list">
                {result.systems.items.map((s) => (
                  <li key={s.id} className="search-page__row">
                    <Link to={`/systems/${s.id}`} className="search-page__link">
                      <span className="search-page__title">{s.name}</span>
                      <span className="badge">{SYSTEM_KIND_LABEL[s.kind]}</span>
                    </Link>
                    {s.description && <p className="search-page__desc">{s.description}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {result.datasets.items.length > 0 && (
            <section className="panel" aria-label="Datasets">
              <div className="search-page__group-head">
                <h2 className="section-title">Datasets ({result.datasets.items.length})</h2>
                {result.datasets.truncated && (
                  <span className="search-page__truncated">Showing top {PAGE_LIMIT} — refine query to narrow</span>
                )}
              </div>
              <ul className="search-page__list">
                {result.datasets.items.map((d) => (
                  <li key={d.id} className="search-page__row">
                    <Link to={`/datasets/${d.id}`} className="search-page__link">
                      <span className="search-page__title">
                        {d.system_name} › {d.name}
                      </span>
                      <span className="badge">{DATASET_KIND_LABEL[d.kind]}</span>
                    </Link>
                    {d.description && <p className="search-page__desc">{d.description}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {result.fields.items.length > 0 && (
            <section className="panel" aria-label="Fields">
              <div className="search-page__group-head">
                <h2 className="section-title">Fields ({result.fields.items.length})</h2>
                {result.fields.truncated && (
                  <span className="search-page__truncated">Showing top {PAGE_LIMIT} — refine query to narrow</span>
                )}
              </div>
              <ul className="search-page__list">
                {result.fields.items.map((f) => (
                  <li key={f.id} className="search-page__row">
                    <Link to={`/datasets/${f.dataset_id}?field=${f.id}`} className="search-page__link">
                      <span className="search-page__title">
                        {f.system_name} › {f.dataset_name} › <code>{f.path}</code>{" "}
                        {f.business_name && <span className="business-name">{f.business_name}</span>}
                      </span>
                      <span className="badge">{f.data_type}</span>
                    </Link>
                    {f.description && <p className="search-page__desc">{f.description}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {result.flows.items.length > 0 && (
            <section className="panel" aria-label="Flows">
              <div className="search-page__group-head">
                <h2 className="section-title">Flows ({result.flows.items.length})</h2>
                {result.flows.truncated && (
                  <span className="search-page__truncated">Showing top {PAGE_LIMIT} — refine query to narrow</span>
                )}
              </div>
              <ul className="search-page__list">
                {result.flows.items.map((fl) => (
                  <li key={fl.id} className="search-page__row">
                    <Link to={`/flows/${fl.id}`} className="search-page__link">
                      <span className="search-page__title">
                        {fl.project_name} › {fl.name}
                      </span>
                      <span className="badge">{fl.status}</span>
                    </Link>
                    {fl.description && <p className="search-page__desc">{fl.description}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {result.mappings.items.length > 0 && (
            <section className="panel" aria-label="Mappings">
              <div className="search-page__group-head">
                <h2 className="section-title">Mappings ({result.mappings.items.length})</h2>
                {result.mappings.truncated && (
                  <span className="search-page__truncated">Showing top {PAGE_LIMIT} — refine query to narrow</span>
                )}
              </div>
              <ul className="search-page__list">
                {result.mappings.items.map((m) => (
                  <li key={`${m.kind}:${m.id}`} className="search-page__row">
                    <Link to={mappingHitUrl(m)} className="search-page__link">
                      <span className="search-page__title">
                        <MappingHitTitle hit={m} />
                      </span>
                      <span className="badge">{MAPPING_HIT_LABEL[m.kind]}</span>
                    </Link>
                    <p className="search-page__desc">{m.snippet}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
