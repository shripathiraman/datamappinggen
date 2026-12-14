import type { LucideIcon } from "lucide-react";
import { useState } from "react";
import { api, ApiError, errorText } from "../api/client";
import type { FlowRef } from "../api/types";

/** Shared pieces of the catalogue screens (systems US-201, datasets US-202). */

export function KindBadge({ icon: Icon, label }: { icon: LucideIcon; label: string }) {
  return (
    <span className="kind">
      <Icon aria-hidden size={16} />
      {label}
    </span>
  );
}

/**
 * Two-step delete. A 409 from the API lists what still depends on the record (flows using it,
 * FR-7, or a system's datasets), so the user sees what to change first.
 */
export function DeleteSection({ path, noun, name, onDeleted }: { path: string; noun: string; name: string; onDeleted: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blockers, setBlockers] = useState<FlowRef[]>([]);
  const [children, setChildren] = useState<{ id: string; name: string }[]>([]);

  async function remove() {
    setBusy(true);
    setError(null);
    setBlockers([]);
    setChildren([]);
    try {
      await api(path, { method: "DELETE" });
      onDeleted();
    } catch (err) {
      setError(errorText(err));
      type Detail = { flows?: FlowRef[]; datasets?: { id: string; name: string }[] };
      const detail = err instanceof ApiError ? (err.body as { detail?: Detail } | null)?.detail : undefined;
      setBlockers(detail?.flows ?? []);
      setChildren(detail?.datasets ?? []);
      setConfirming(false);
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
          {children.length > 0 && (
            <ul className="blockers" aria-label={`Datasets of this ${noun}`}>
              {children.map((d) => (
                <li key={d.id}>{d.name}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {confirming ? (
        <>
          <p>
            Delete {name}? This can't be undone.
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
