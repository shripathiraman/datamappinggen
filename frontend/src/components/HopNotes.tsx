import { useState, type FormEvent } from "react";
import { errorText } from "../api/client";
import { hopApi } from "../api/mappings";
import type { Flow, FlowHop } from "../api/types";
import { TextArea } from "./Field";

/** US-2203: the hop's filter and join note, above its mapping grid. Nothing when neither is set. */
export function HopNotes({ hop }: { hop: FlowHop }) {
  const notes = [
    ["Filter", hop.filter],
    ["Join", hop.join],
  ].filter(([, text]) => text);
  if (notes.length === 0) return null;
  return (
    <dl className="hop-notes" aria-label="Filter and join notes">
      {notes.map(([label, text]) => (
        <div key={label}>
          <dt>{label}</dt>
          {/* A long note scrolls in place, so the grid stays on screen. */}
          <dd tabIndex={0}>{text}</dd>
        </div>
      ))}
    </dl>
  );
}

export function HopNotesForm({ flowId, hop, onSaved }: { flowId: string; hop: FlowHop; onSaved: (f: Flow) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      onSaved(
        await hopApi.saveNotes(flowId, hop.source_node_id, hop.target_node_id, {
          filter: String(f.get("filter")),
          join: String(f.get("join")),
        }),
      );
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      <TextArea
        label="Filter"
        name="filter"
        rows={5}
        maxLength={4000}
        defaultValue={hop.filter ?? ""}
        hint="Which rows this hop moves, e.g. status = 'PAID'"
      />
      <TextArea
        label="Join"
        name="join"
        rows={5}
        maxLength={4000}
        defaultValue={hop.join ?? ""}
        hint="How its tables are joined, e.g. orders o JOIN customers c ON c.id = o.customer_id"
      />
      <div className="actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? "Saving…" : "Save notes"}
        </button>
      </div>
    </form>
  );
}
