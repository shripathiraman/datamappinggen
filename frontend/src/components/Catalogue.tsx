import { ArrowLeft, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { Link, useLocation } from "react-router";
import { api, ApiError, errorText } from "../api/client";
import type { FlowRef, MappingRef, NamedRef } from "../api/types";

/** Shared pieces of the catalogue screens (systems US-201, datasets US-202, fields US-203). */

/** US-208: return the Catalogue URL stored in router state when the user navigated from Catalogue. */
export function useCatalogueOrigin(): string | null {
  const { state } = useLocation();
  const raw = state && typeof state === "object" ? (state as { fromCatalogue?: unknown }).fromCatalogue : undefined;
  return typeof raw === "string" && raw.startsWith("/catalogue") ? raw : null;
}

/** US-208: contextual "← Back to Catalogue" link shown only when arriving from the Catalogue. */
export function BackToCatalogue() {
  const origin = useCatalogueOrigin();
  if (!origin) return null;
  return (
    <div className="cat-back">
      <Link to={origin} className="cat-back__link">
        <ArrowLeft aria-hidden size={15} />
        Back to Catalogue
      </Link>
    </div>
  );
}

export function KindBadge({ icon: Icon, label }: { icon: LucideIcon; label: string }) {
  return (
    <span className="kind">
      <Icon aria-hidden size={16} />
      {label}
    </span>
  );
}

/** The mappings a change or delete is about. The API lists only the first ones of a long list. */
export function MappingList({ label, mappings, total }: { label: string; mappings: MappingRef[]; total: number }) {
  return (
    <>
      <ul className="blockers" aria-label={label}>
        {mappings.map((m) => (
          <li key={m.id}>
            {m.flow.project_name} › <strong>{m.flow.name}</strong> → <code>{m.target_path}</code>
          </li>
        ))}
      </ul>
      {total > mappings.length && <p>…and {total - mappings.length} more</p>}
    </>
  );
}

/**
 * Two-step delete. A 409 from the API lists what still depends on the record (flows or mappings
 * using it, FR-7; a system's datasets; a dataset's or field's fields), so the user sees what to
 * change first.
 */
export function DeleteSection({
  path,
  noun,
  name,
  onDeleted,
  warning,
  onRefused,
}: {
  path: string;
  noun: string;
  name: string;
  onDeleted: () => void;
  /** Extra line in the confirm step, e.g. what else the delete takes with it. */
  warning?: string;
  /** Called on a 409 or 404, so the caller can reload data that went stale. */
  onRefused?: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blockers, setBlockers] = useState<FlowRef[]>([]);
  const [mappings, setMappings] = useState<MappingRef[]>([]);
  const [mappingTotal, setMappingTotal] = useState(0);
  const [children, setChildren] = useState<{ label: string; items: NamedRef[]; total?: number } | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    setBlockers([]);
    setMappings([]);
    setChildren(null);
    try {
      await api(path, { method: "DELETE" });
      onDeleted();
    } catch (err) {
      setError(errorText(err));
      type Detail = { flows?: FlowRef[]; mappings?: MappingRef[]; datasets?: NamedRef[]; fields?: NamedRef[]; lookups?: NamedRef[]; count?: number };
      const raw = err instanceof ApiError ? (err.body as { detail?: unknown } | null)?.detail : undefined;
      const detail: Detail = raw && typeof raw === "object" ? (raw as Detail) : {};
      setBlockers(detail.flows ?? []);
      setMappings(detail.mappings ?? []);
      setMappingTotal(detail.count ?? 0);
      if (detail.datasets?.length) setChildren({ label: `Datasets of this ${noun}`, items: detail.datasets, total: detail.count });
      else if (detail.fields?.length) setChildren({ label: noun === "field" ? "Nested fields" : `Fields of this ${noun}`, items: detail.fields, total: detail.count });
      else if (detail.lookups) setChildren({ label: `Lookups reading this ${noun}`, items: detail.lookups });
      setConfirming(false);
      if (err instanceof ApiError && (err.status === 409 || err.status === 404)) onRefused?.();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="danger" aria-label={`Delete ${noun}`}>
      {error && (
        <div className="alert alert--error" role="alert">
          <p>{error}</p>
          {blockers.length > 0 && (
            <ul className="blockers" aria-label={`Flows using this ${noun}`}>
              {blockers.map((f) => (
                <li key={f.id}>
                  {f.project_name} › <strong>{f.name}</strong>
                </li>
              ))}
            </ul>
          )}
          {mappings.length > 0 && <MappingList label={`Mappings using this ${noun}`} mappings={mappings} total={mappingTotal} />}
          {children && (
            <>
              <ul className="blockers" aria-label={children.label}>
                {children.items.map((d) => (
                  <li key={d.id}>{d.name}</li>
                ))}
              </ul>
              {children.total !== undefined && children.total > children.items.length && (
                <p>…and {children.total - children.items.length} more</p>
              )}
            </>
          )}
        </div>
      )}
      {confirming ? (
        <>
          <p>
            Delete {name}? {warning && <strong>{warning} </strong>}This can't be undone.
          </p>
          <div className="actions">
            <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn--danger" disabled={busy} onClick={remove}>
              {busy ? "Deleting…" : `Yes, delete ${noun}`}
            </button>
          </div>
        </>
      ) : (
        <button type="button" className="btn btn--danger" onClick={() => setConfirming(true)}>
          Delete {noun}
        </button>
      )}
    </section>
  );
}
