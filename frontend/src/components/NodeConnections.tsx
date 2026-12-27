import { useEffect, useRef, useState, type FormEvent } from "react";
import { connectableTargets, diagramEdges, hopPairs, flowEdges } from "../api/flows";
import { connectionApi, edgeApi, nodeName } from "../api/nodes";
import type { Flow, FlowEdge, FlowHop, FlowNode } from "../api/types";
import { ConfirmButton } from "./ConfirmButton";
import { SelectField, TextField } from "./Field";
import { MappingWarning } from "./NodeEditor";
import type { NodeCalls } from "./useNodeCalls";

const labelled = (n: FlowNode) => `${n.position}. ${nodeName(n)}${n.label ? ` (${n.label})` : ""}`;

/**
 * US-2005: one node's connections, inside its drawer. Lists what it sends data to (each with a
 * branch label) and what it receives from; "Connect to" only offers nodes that would not loop
 * back, so a loop is never one click away.
 */
export function NodeConnections({ flow, node, calls, focus }: { flow: Flow; node: FlowNode; calls: NodeCalls; focus: boolean }) {
  const edges = diagramEdges(flow);
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const outgoing = edges.filter((e) => e.source_node_id === node.id);
  const incoming = edges.filter((e) => e.target_node_id === node.id);
  const targets = connectableTargets(flow.nodes, hopPairs(flow.nodes, flowEdges(flow)), node.id);
  const [targetId, setTargetId] = useState("");
  const [label, setLabel] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const locked = calls.busy || calls.pending !== null;

  // Opened from a node's dot: land on Connections. Two frames, so this runs after the drawer
  // has opened and reset its own focus and scroll.
  useEffect(() => {
    if (!focus) return;
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        heading.current?.scrollIntoView({ block: "start" });
        heading.current?.focus({ preventScroll: true });
      });
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [focus, node.id]);

  // A pick that is no longer offered (just connected, or would now loop) falls back to the first choice.
  const picked = targets.some((t) => t.id === targetId) ? targetId : (targets[0]?.id ?? "");

  async function connect(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const target = byId.get(picked);
    if (!target) return;
    const ok = await calls.run(
      edgeApi.add(flow.id, { source_node_id: node.id, target_node_id: target.id, edge_label: label.trim() || null }),
      `Connected ${nodeName(node)} to ${nodeName(target)}.`,
    );
    if (ok) setLabel("");
  }

  async function remove(edge: FlowEdge) {
    const s = byId.get(edge.source_node_id);
    const t = byId.get(edge.target_node_id);
    if (!s || !t) return;
    await calls.run(connectionApi.remove(flow, edge), `Removed the connection ${nodeName(s)} to ${nodeName(t)}.`);
  }

  const hopOf = (edge: FlowEdge) => flow.hops.find((x) => x.source_node_id === edge.source_node_id && x.target_node_id === edge.target_node_id);

  return (
    <section className="stack stack--tight" aria-labelledby="node-connections-heading">
      <h3 id="node-connections-heading" ref={heading} tabIndex={-1} className="section-title">
        Connections
      </h3>
      {calls.error && (
        <p className="alert alert--error" role="alert">
          {calls.error}
        </p>
      )}
      {calls.pending && <MappingWarning detail={calls.pending.detail} busy={calls.busy} onConfirm={() => void calls.confirm()} onCancel={calls.cancel} />}

      <h4 className="mapping-panel__label">Sends data to</h4>
      {outgoing.length === 0 ? (
        <p className="connect-list__note">Nothing yet. This node ends the flow.</p>
      ) : (
        <ul className="connect-list" aria-label="Sends data to">
          {outgoing.map((e) => {
            const t = byId.get(e.target_node_id);
            return t ? (
              <ConnectionRow key={`${e.id}:${e.edge_label ?? ""}`} flow={flow} edge={e} other={t} hop={hopOf(e)} calls={calls} locked={locked} onRemove={() => remove(e)} />
            ) : null;
          })}
        </ul>
      )}

      {targets.length > 0 ? (
        <form className="stack stack--tight" onSubmit={connect} aria-label="Add a connection">
          <SelectField label="Connect to" data-no-dirty="" value={picked} onChange={(ev) => setTargetId(ev.target.value)}>
            {targets.map((t) => (
              <option key={t.id} value={t.id}>
                {labelled(t)}
              </option>
            ))}
          </SelectField>
          <TextField label="Branch label (optional)" data-no-dirty="" value={label} onChange={(ev) => setLabel(ev.target.value)} placeholder="e.g. primary, fallback" maxLength={128} autoComplete="off" />
          <div className="actions">
            <button type="submit" className="btn btn--secondary btn--sm" disabled={locked || !picked}>
              Connect
            </button>
          </div>
        </form>
      ) : (
        flow.nodes.length > 1 && <p className="connect-list__note">No other node can take data from this one without looping back.</p>
      )}

      <h4 className="mapping-panel__label">Receives data from</h4>
      {incoming.length === 0 ? (
        <p className="connect-list__note">Nothing yet. This node starts the flow.</p>
      ) : (
        <ul className="connect-list" aria-label="Receives data from">
          {incoming.map((e) => {
            const s = byId.get(e.source_node_id);
            return s ? (
              <ConnectionRow key={`${e.id}:${e.edge_label ?? ""}`} flow={flow} edge={e} other={s} hop={hopOf(e)} calls={calls} locked={locked} onRemove={() => remove(e)} />
            ) : null;
          })}
        </ul>
      )}
      <p className="connect-list__note">Tip: drag from a node's dot onto another node in the diagram to connect them.</p>
    </section>
  );
}

function ConnectionRow({
  flow,
  edge,
  other,
  hop,
  calls,
  locked,
  onRemove,
}: {
  flow: Flow;
  edge: FlowEdge;
  other: FlowNode;
  hop: FlowHop | undefined;
  calls: NodeCalls;
  locked: boolean;
  onRemove: () => Promise<void>;
}) {
  // Keyed by its saved label, so a save elsewhere resets the box.
  const [label, setLabel] = useState(edge.edge_label ?? "");
  const dirty = label.trim() !== (edge.edge_label ?? "");
  const name = labelled(other);
  const mapped = hop ? hop.mapped + hop.not_needed : 0;
  // Removing these lists what goes with them and asks, so don't ask twice.
  const warns = mapped > 0 || Boolean(hop?.filter || hop?.join);
  const removeName = `Remove connection with ${name}`;

  return (
    <li className="connect-row">
      <div className="connect-row__head">
        <span className="connect-row__name">
          {name}
          {mapped > 0 && <span className="connect-list__note"> · {mapped} mapped</span>}
        </span>
        {warns ? (
          <button type="button" className="btn btn--ghost btn--sm" aria-label={removeName} disabled={locked} onClick={() => void onRemove()}>
            Remove
          </button>
        ) : (
          <ConfirmButton
            className="btn btn--ghost btn--sm"
            label="Remove"
            ariaLabel={removeName}
            question={`Remove the connection with ${name}?`}
            confirmLabel="Yes, remove"
            disabled={locked}
            onConfirm={onRemove}
          />
        )}
      </div>
      <form
        className="connect-row__label"
        onSubmit={(e) => {
          e.preventDefault();
          void calls.run(connectionApi.relabel(flow, edge, label.trim() || null), label.trim() ? `Labelled the connection "${label.trim()}".` : "Cleared the connection's label.");
        }}
      >
        <TextField label="Branch label" aria-label={`Branch label for ${name}`} data-no-dirty="" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. primary, fallback" maxLength={128} autoComplete="off" />
        {dirty && (
          <button type="submit" className="btn btn--secondary btn--sm" disabled={locked}>
            Save label
          </button>
        )}
      </form>
    </li>
  );
}
