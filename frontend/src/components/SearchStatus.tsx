import { totalSearchHits } from "../api/search";
import type { GlobalSearchResult } from "../api/types";

/** Tells screen readers how a search went, since the focus stays in the search box (WCAG 4.1.3). */
export function SearchStatus({ loading, result, error }: { loading: boolean; result: GlobalSearchResult | null; error?: string | null }) {
  const hits = result ? totalSearchHits(result) : null;
  const text = loading ? "Searching…" : hits === 0 ? "No matches" : hits ? `${hits} ${hits === 1 ? "result" : "results"} shown` : error;
  return (
    <p className="sr-only" aria-live="polite">
      {text}
    </p>
  );
}
