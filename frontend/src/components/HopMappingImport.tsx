import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, errorText } from "../api/client";
import { flowHops } from "../api/flows";
import type { Flow, FlowNode, FlowSummary, Project } from "../api/types";
import { SelectField } from "./Field";
import { MappingImport } from "./MappingImport";

const nodeName = (n: FlowNode) => `${n.position}. ${n.dataset?.name ?? n.node_type}`;

/**
 * US-503 on the Import page: pick the project, flow and hop a mappings file belongs to, then the
 * same preview and import as the flow page's "Import from file".
 */
export function HopMappingImport() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projectId, setProjectId] = useState("");
  // Loaded lists remember which choice they belong to, so a new choice shows "Loading…" at once.
  const [loadedFlows, setFlows] = useState<{ projectId: string; flows: FlowSummary[] } | null>(null);
  const [flowId, setFlowId] = useState("");
  const [loadedFlow, setFlow] = useState<Flow | null>(null);
  const [hopTarget, setHopTarget] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    api<Project[]>("/projects").then(
      (p) => current && setProjects(p),
      (e) => current && setError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    if (!projectId) return;
    let current = true;
    api<FlowSummary[]>(`/projects/${projectId}/flows`).then(
      (f) => current && setFlows({ projectId, flows: f }),
      (e) => current && setError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, [projectId]);

  useEffect(() => {
    if (!flowId) return;
    let current = true;
    api<Flow>(`/flows/${flowId}`).then(
      (f) => current && setFlow(f),
      (e) => current && setError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, [flowId]);

  const flows = loadedFlows?.projectId === projectId ? loadedFlows.flows : null;
  const flow = loadedFlow?.id === flowId ? loadedFlow : null;
  const hops = flow ? flowHops(flow.nodes) : [];
  const hop = hops.find(([, t]) => t.id === hopTarget);
  const linked = hop && hop[0].dataset && hop[1].dataset;

  return (
    <section className="import-template" aria-labelledby="mapping-import">
      <div>
        <h2 id="mapping-import" className="section-title">
          Import mappings
        </h2>
        <p className="muted">A mappings file fills one hop of one flow. Pick the hop, then upload the file. You see what each row will do before anything is saved.</p>
      </div>
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      <div className="import-upload">
        <SelectField
          label="Project"
          value={projectId}
          disabled={!projects}
          onChange={(e) => {
            setProjectId(e.target.value);
            setFlowId("");
            setHopTarget("");
          }}
        >
          <option value="">{projects ? "Choose a project" : "Loading…"}</option>
          {projects?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Flow"
          value={flowId}
          disabled={!flows}
          onChange={(e) => {
            setFlowId(e.target.value);
            setHopTarget("");
          }}
        >
          <option value="">{projectId && !flows ? "Loading…" : flows?.length === 0 ? "This project has no flows" : "Choose a flow"}</option>
          {flows?.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </SelectField>
        <SelectField label="Hop" value={hopTarget} disabled={!flow || hops.length === 0} onChange={(e) => setHopTarget(e.target.value)}>
          <option value="">{flowId && !flow ? "Loading…" : flow && hops.length === 0 ? "This flow has fewer than two nodes" : "Choose a hop"}</option>
          {hops.map(([s, t]) => (
            <option key={t.id} value={t.id}>
              {nodeName(s)} to {nodeName(t)}
            </option>
          ))}
        </SelectField>
      </div>
      {hop && !linked && (
        <p className="alert alert--error" role="alert">
          Link a dataset to both nodes of this hop on <Link to={`/flows/${flowId}`}>the flow page</Link> before importing.
        </p>
      )}
      {hop && linked && (
        <>
          <MappingImport key={hop[1].id} flowId={flowId} sourceNodeId={hop[0].id} targetNodeId={hop[1].id} onImported={() => undefined} />
          <p>
            <Link to={`/flows/${flowId}?hop=${hop[1].id}`}>Open this hop's mappings</Link>
          </p>
        </>
      )}
    </section>
  );
}
