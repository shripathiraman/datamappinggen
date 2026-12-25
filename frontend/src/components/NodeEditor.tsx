import { useEffect, useId, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, errorText } from "../api/client";
import { nodeApi, nodeName } from "../api/nodes";
import type { NodeCalls } from "./useNodeCalls";
import {
  DATASET_KIND_LABEL,
  DATASET_KINDS,
  NODE_TYPES,
  type Dataset,
  type DatasetKind,
  type Flow,
  type FlowNode,
  type MappingDropDetail,
  type NodeType,
  type SearchResult,
  type System,
} from "../api/types";
import { SelectField, TextField } from "./Field";

/** US-303: the parts of the flow screen that change nodes. */

/** The dataset a node points at, as shown in a picker: "System › Dataset". */
export interface PickedDataset {
  id: string;
  name: string;
  system_name: string;
  kind: DatasetKind;
}

/** AC2: lists the mappings a node change deletes and asks before going ahead. */
export function MappingWarning({
  detail,
  busy,
  onConfirm,
  onCancel,
}: {
  detail: MappingDropDetail;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const n = detail.mapping_count;
  const what = [n > 0 && `${n} mapping${n === 1 ? "" : "s"}`, detail.note_count > 0 && "the notes"].filter(Boolean).join(" and ");
  return (
    <div className="alert alert--warn stack stack--tight" role="alert">
      <p>{detail.message}</p>
      {n > 0 && (
        <ul className="blockers" aria-label="Mappings that will be deleted">
          {detail.mappings.map((m) => (
            <li key={m.id}>
              {m.flow.name} → <code>{m.target_path}</code>
            </li>
          ))}
        </ul>
      )}
      <div className="actions">
        <button type="button" className="btn btn--secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn btn--danger" disabled={busy} onClick={onConfirm}>
          {busy ? "Working…" : `Yes, delete ${what}`}
        </button>
      </div>
    </div>
  );
}

/** Add or edit one node: type, where it goes (new nodes), label and dataset. */
export function NodeForm({
  flow,
  node,
  calls,
  onDone,
}: {
  flow: Flow;
  node: FlowNode | null;
  calls: NodeCalls;
  onDone: () => void;
}) {
  const [dataset, setDataset] = useState<PickedDataset | null>(
    node?.dataset ? { id: node.dataset.id, name: node.dataset.name, system_name: node.dataset.system_name, kind: node.dataset.kind } : null,
  );

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const label = String(f.get("label") ?? "").trim() || null;
    const node_type = String(f.get("node_type")) as NodeType;
    const datasetId = dataset?.id ?? null;
    let ok: boolean;
    if (node) {
      const body: Record<string, unknown> = { node_type, label };
      if (datasetId !== node.dataset_id) body.dataset_id = datasetId;
      ok = await calls.run(nodeApi.update(node.id, body), `Saved node ${node.position}.`);
    } else {
      // US-2005: a new node is connected from exactly the node picked here (or from none).
      const from = String(f.get("receives_from") ?? "");
      const source = flow.nodes.find((n) => n.id === from);
      ok = await calls.run(
        nodeApi.add(flow.id, { node_type, label, dataset_id: datasetId, receives_from: source ? [source.id] : [] }),
        `Added a ${node_type} node${source ? ` after ${source.position}. ${nodeName(source)}` : ""}.`,
      );
    }
    if (ok) onDone();
  }

  return (
    <form className="stack" onSubmit={submit}>
      {calls.error && (
        <p className="alert alert--error" role="alert">
          {calls.error}
        </p>
      )}
      <SelectField label="Type" name="node_type" defaultValue={node?.node_type ?? "DB"}>
        {NODE_TYPES.map((t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
      </SelectField>
      {!node && flow.nodes.length > 0 && (
        <SelectField
          label="Receives data from"
          name="receives_from"
          defaultValue={flow.nodes[flow.nodes.length - 1]?.id}
          hint="Draws an arrow from that node to the new one. Change connections later in the node's panel or by dragging on the diagram."
        >
          {flow.nodes.map((n) => (
            <option key={n.id} value={n.id}>
              {n.position}. {nodeName(n)}
              {n.label ? ` (${n.label})` : ""}
            </option>
          ))}
          <option value="">Nothing yet (not connected)</option>
        </SelectField>
      )}
      <TextField
        label="Label (optional)"
        name="label"
        maxLength={128}
        defaultValue={node?.label ?? ""}
        autoComplete="off"
        hint="A short note shown on the node, e.g. Checkout screen."
      />
      <DatasetPicker value={dataset} onChange={setDataset} />
      {calls.pending ? (
        <MappingWarning detail={calls.pending.detail} busy={calls.busy} onConfirm={() => calls.confirm().then((ok) => ok && onDone())} onCancel={calls.cancel} />
      ) : (
        <div className="actions">
          <button type="submit" className="btn btn--primary" disabled={calls.busy}>
            {calls.busy ? "Saving…" : node ? "Save node" : "Add node"}
          </button>
        </div>
      )}
    </form>
  );
}

/** AC1: search-select an existing dataset, or create one inline. */
export function DatasetPicker({ legend = "Dataset", value, onChange }: { legend?: string; value: PickedDataset | null; onChange: (d: PickedDataset | null) => void }) {
  const searchId = useId();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<PickedDataset[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let current = true;
    const params = new URLSearchParams({ entity: "dataset", limit: "20" });
    if (q.trim()) params.set("q", q.trim());
    const t = window.setTimeout(() => {
      api<SearchResult>(`/catalogue/search?${params}`).then(
        (r) => {
          if (!current) return;
          setError(null);
          setTruncated(r.truncated);
          setHits(r.hits.map((h) => ({ id: h.id, name: h.name, system_name: h.system_name, kind: h.dataset_kind ?? "table" })));
        },
        (e) => current && setError(errorText(e)),
      );
    }, 250);
    return () => {
      current = false;
      window.clearTimeout(t);
    };
  }, [q]);

  return (
    <fieldset className="choice picker">
      <legend>{legend}</legend>
      <p className="picker__current" aria-live="polite">
        {value ? (
          <>
            Linked to <strong>{value.system_name} › {value.name}</strong> ({DATASET_KIND_LABEL[value.kind]})
          </>
        ) : (
          "No dataset linked."
        )}
      </p>
      {value && (
        <div>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => onChange(null)}>
            Unlink dataset
          </button>
        </div>
      )}
      {creating ? (
        <InlineDataset
          onCreated={(d) => {
            onChange(d);
            setCreating(false);
          }}
          onCancel={() => setCreating(false)}
        />
      ) : (
        <>
          <div className="field">
            <label htmlFor={searchId}>Search datasets</label>
            <input
              id={searchId}
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                // Enter here means "search", not "save" (this box sits inside a form).
                if (e.key === "Enter") e.preventDefault();
              }}
              autoComplete="off"
              placeholder="Name, system or description"
            />
          </div>
          {error && (
            <p className="alert alert--error" role="alert">
              {error}
            </p>
          )}
          {hits && hits.length === 0 && <p className="field__hint">No datasets match.</p>}
          {hits && hits.length > 0 && (
            <ul className="picker__hits" aria-label="Matching datasets">
              {hits.map((h) => (
                <li key={h.id}>
                  <button type="button" className="picker__hit" aria-pressed={value?.id === h.id} onClick={() => onChange(h)}>
                    <span>
                      {h.system_name} › <strong>{h.name}</strong>
                    </span>
                    <span className="picker__kind">{DATASET_KIND_LABEL[h.kind]}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {truncated && <p className="field__hint">Showing the first 20. Type to narrow the list.</p>}
          <div>
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setCreating(true)}>
              Create a new dataset
            </button>
          </div>
        </>
      )}
    </fieldset>
  );
}

/** Creates a dataset in the catalogue without leaving the flow (AC1). Not a <form>: it sits inside one. */
function InlineDataset({ onCreated, onCancel }: { onCreated: (d: PickedDataset) => void; onCancel: () => void }) {
  const [systems, setSystems] = useState<System[] | null>(null);
  const [systemId, setSystemId] = useState("");
  const [name, setName] = useState("");
  const [kind, setKind] = useState<DatasetKind>("table");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<System[]>("/systems").then(
      (s) => {
        setSystems(s);
        setSystemId((cur) => cur || s[0]?.id || "");
      },
      (e) => setError(errorText(e)),
    );
  }, []);

  async function create() {
    const system = systems?.find((s) => s.id === systemId);
    if (!system) return;
    if (!name.trim()) {
      setError("Enter a dataset name.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const d = await api<Dataset>(`/systems/${system.id}/datasets`, { method: "POST", body: { name: name.trim(), kind } });
      onCreated({ id: d.id, name: d.name, system_name: system.name, kind: d.kind });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (systems && systems.length === 0) {
    return (
      <div className="stack stack--tight">
        <p>
          The catalogue has no systems yet. <Link to="/systems">Add a system</Link> first, then come back.
        </p>
        <div>
          <button type="button" className="btn btn--secondary btn--sm" onClick={onCancel}>
            Back to search
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="picker__new stack stack--tight" role="group" aria-label="New dataset">
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      <SelectField label="System" value={systemId} onChange={(e) => setSystemId(e.target.value)}>
        {(systems ?? []).map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </SelectField>
      <TextField
        label="Dataset name"
        value={name}
        maxLength={128}
        autoComplete="off"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault(); // don't submit the node form
            void create();
          }
        }}
      />
      <SelectField label="Dataset kind" value={kind} onChange={(e) => setKind(e.target.value as DatasetKind)}>
        {DATASET_KINDS.map((k) => (
          <option key={k} value={k}>
            {DATASET_KIND_LABEL[k]}
          </option>
        ))}
      </SelectField>
      <div className="actions">
        <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn btn--primary btn--sm" disabled={busy || !systems} onClick={create}>
          {busy ? "Creating…" : "Create and link"}
        </button>
      </div>
    </div>
  );
}

/** Remove a node, two steps; a node with mappings also shows the AC2 warning. */
export function RemoveNode({ node, calls, onDone }: { node: FlowNode; calls: NodeCalls; onDone: () => void }) {
  const [confirming, setConfirming] = useState(false);
  if (calls.pending) return null; // the form shows the mapping warning
  return (
    <section className="danger" aria-label="Remove node">
      {confirming ? (
        <>
          <p>Remove node {node.position} from this flow? Its connections go with it; other connections stay as they are. The dataset stays in the catalogue.</p>
          <div className="actions">
            <button type="button" className="btn btn--secondary" disabled={calls.busy} onClick={() => setConfirming(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--danger"
              disabled={calls.busy}
              onClick={async () => {
                if (await calls.run(nodeApi.remove(node.id), `Removed node ${node.position}.`)) onDone();
                setConfirming(false);
              }}
            >
              {calls.busy ? "Removing…" : "Yes, remove node"}
            </button>
          </div>
        </>
      ) : (
        <button type="button" className="btn btn--danger" onClick={() => setConfirming(true)}>
          Remove node
        </button>
      )}
    </section>
  );
}
