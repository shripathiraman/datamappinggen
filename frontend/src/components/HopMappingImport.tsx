import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, errorText } from "../api/client";
import { flowEdges, flowHops } from "../api/flows";
import { editableProjects } from "../api/projects";
import type { Flow, FlowNode, FlowSummary, Project } from "../api/types";
import { SelectField } from "./Field";
import { MappingImport } from "./MappingImport";
import { hopUrl } from "../routes";

/** A load for one pick: its value, or why it failed. */
type Loaded<T> = { pick: number } & ({ value: T; error?: undefined } | { value?: undefined; error: string });

const nodeName = (n: FlowNode) => `${n.position}. ${n.dataset?.name ?? n.node_type}`;

interface Props {
  /** When true, rendered inside the centered wide modal (omits duplicate outer heading). */
  inModal?: boolean;
  /** US-1803: notifies the parent modal while an import commit is actively running. */
  onCommittingChange?: (committing: boolean) => void;
}

/**
 * US-503 on the Import page: pick the project, flow and hop a mappings file belongs to, then the
 * same preview and import as the flow page's "Import from file".
 */
export function HopMappingImport({ inModal = false, onCommittingChange }: Props) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [projectId, setProjectId] = useState("");
  const [flowId, setFlowId] = useState("");
  const [hopTarget, setHopTarget] = useState("");
  // Bumped by a new pick and by "Try again". A load or error counts only for the pick it was made
  // for, so a new pick never shows an old flow, list or error.
  const [projectPick, setProjectPick] = useState(0);
  const [flowPick, setFlowPick] = useState(0);
  const [loadedFlows, setFlows] = useState<Loaded<FlowSummary[]> | null>(null);
  const [loadedFlow, setFlow] = useState<Loaded<Flow> | null>(null);

  useEffect(() => {
    let current = true;
    editableProjects().then(
      (p) => current && setProjects(p),
      (e) => current && setProjectsError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    if (!projectId) return;
    let current = true;
    api<FlowSummary[]>(`/projects/${projectId}/flows`).then(
      (f) => current && setFlows({ pick: projectPick, value: f }),
      (e) => current && setFlows({ pick: projectPick, error: errorText(e) }),
    );
    return () => {
      current = false;
    };
  }, [projectId, projectPick]);

  useEffect(() => {
    if (!flowId) return;
    let current = true;
    api<Flow>(`/flows/${flowId}`).then(
      (f) => current && setFlow({ pick: flowPick, value: f }),
      (e) => current && setFlow({ pick: flowPick, error: errorText(e) }),
    );
    return () => {
      current = false;
    };
  }, [flowId, flowPick]);

  const flowsNow = loadedFlows?.pick === projectPick ? loadedFlows : null;
  const flowNow = flowId && loadedFlow?.pick === flowPick ? loadedFlow : null;
  const flows = flowsNow?.value ?? null;
  const flow = flowNow?.value ?? null;
  const loadError = flowsNow?.error ?? flowNow?.error ?? null;
  // US-1601: a branching flow's hops are its edges; a hop is its (source, target) pair.
  const hops = flow ? flowHops(flow.nodes, flowEdges(flow)) : [];
  const hopKey = ([s, t]: [FlowNode, FlowNode]) => `${s.id}>${t.id}`;
  const hop = hops.find((h) => hopKey(h) === hopTarget);
  const linked = hop && hop[0].dataset && hop[1].dataset;
  const flowsLoading = projectId !== "" && !flowsNow;
  const flowLoading = flowId !== "" && !flowNow;

  const content = projects?.length === 0 ? (
    <p>
      You can't change any project, so there is no flow to import mappings into. <Link to="/projects">Open Projects</Link> to create one, or ask an Owner to make you an Editor of theirs.
    </p>
  ) : (
    <>
      <p className="muted">A mappings file fills one hop of one flow. Pick the hop, then upload the file. You see what each row will do before anything is saved.</p>
      {projectsError && (
        <p className="alert alert--error" role="alert">
          {projectsError}
        </p>
      )}
      {loadError && (
        <div className="alert alert--error" role="alert">
          <p>{loadError}</p>
          <button type="button" className="btn btn--secondary" onClick={() => (flowsNow?.error ? setProjectPick : setFlowPick)((n) => n + 1)}>
            Try again
          </button>
        </div>
      )}
      <div className="hop-picker-grid">
        <SelectField
          data-no-dirty=""
          label="Project"
          value={projectId}
          disabled={!projects}
          onChange={(e) => {
            setProjectId(e.target.value);
            setFlowId("");
            setHopTarget("");
            setProjectPick((n) => n + 1);
            setFlowPick((n) => n + 1);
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
          data-no-dirty=""
          label="Flow"
          value={flowId}
          disabled={!flows}
          onChange={(e) => {
            setFlowId(e.target.value);
            setHopTarget("");
            setFlowPick((n) => n + 1);
          }}
        >
          <option value="">{flowsLoading ? "Loading…" : flowsNow?.error ? "Couldn't load flows" : flows?.length === 0 ? "This project has no flows" : "Choose a flow"}</option>
          {flows?.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </SelectField>
        <SelectField data-no-dirty="" label="Hop" value={hopTarget} disabled={!flow || hops.length === 0} onChange={(e) => setHopTarget(e.target.value)}>
          <option value="">{flowLoading ? "Loading…" : flowNow?.error ? "Couldn't load the flow" : flow && hops.length === 0 ? "This flow has fewer than two nodes" : "Choose a hop"}</option>
          {hops.map((h) => (
            <option key={hopKey(h)} value={hopKey(h)}>
              {nodeName(h[0])} to {nodeName(h[1])}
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
          <MappingImport
            key={hopKey(hop)}
            flowId={flowId}
            sourceNodeId={hop[0].id}
            targetNodeId={hop[1].id}
            projectId={projectId || null}
            onImported={() => undefined}
            onCommittingChange={onCommittingChange}
            completionLink={<Link to={hopUrl(flowId, hop[1].id, null, hop[0].id)}>Open this hop&apos;s mappings</Link>}
          />
        </>
      )}
    </>
  );

  if (inModal) return <div className="stack stack--tight">{content}</div>;
  return (
    <section className="import-template" aria-labelledby="mapping-import">
      <h2 id="mapping-import" className="section-title">
        Import mappings
      </h2>
      {content}
    </section>
  );
}
