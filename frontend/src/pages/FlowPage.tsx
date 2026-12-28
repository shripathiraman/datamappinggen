import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router";
import { ChevronDown, ChevronUp, Waypoints } from "lucide-react";
import { api, errorText, isMissing } from "../api/client";
import { hopApi, type OpenQuestion } from "../api/mappings";
import { editableProjects } from "../api/projects";
import { QUESTION_TARGET_LABELS } from "../api/questions";
import {
  FLOW_STATUS_LABEL,
  type Flow,
  type FlowNode,
  type FlowStatus,
  type FlowTemplate,
  type Project,
} from "../api/types";
import { AuditStamp } from "../components/AuditStamp";
import { DeleteSection } from "../components/Catalogue";
import { Dialog } from "../components/Dialog";
import { DropMenu } from "../components/DropMenu";
import { SelectField, TextArea, TextField } from "../components/Field";
import { BackToImpact, useImpactOrigin } from "../components/BackToImpact";
import { MappingSection } from "../components/MappingGrid";
import { lineageUrl, projectUrl } from "../routes";
import { NodeChain } from "../components/NodeChain";
import { OpenQuestions } from "../components/OpenQuestions";
import { edgeApi, nodeName } from "../api/nodes";
import { MappingWarning, NodeForm, RemoveNode } from "../components/NodeEditor";
import { NodeConnections } from "../components/NodeConnections";
import { useNodeCalls } from "../components/useNodeCalls";
import {
  completeness,
  diagramEdges,
  flowEdges,
  hopComplete,
  hopPairs,
  incompleteHops,
  scenarioLabel,
  selectedHop,
  unconnectedNodes,
} from "../api/flows";
import { MyRole } from "../components/MyRole";
import { MissingPage } from "./ForbiddenPage";
import { usePageTitle } from "../components/usePageTitle";

/**
 * US-302: one flow and its node chain; US-303: add, edit, move and remove its nodes;
 * US-304: the chain is a diagram with each hop's completeness; US-401: map each hop;
 * US-305: clone the flow into this or another project.
 */
export function FlowPage() {
  const { flowId = "" } = useParams();
  return <FlowDetail key={flowId} flowId={flowId} />;
}

function FlowDetail({ flowId }: { flowId: string }) {
  const location = useLocation();
  // Arrived from "New flow" or "Clone flow": say so once, then forget it.
  const [arrival] = useState(
    () =>
      (location.state as { created?: boolean; clonedFrom?: string } | null) ??
      null,
  );
  const [cloning, setCloning] = useState(false);
  // US-2004: the diagram strip can be folded away; the choice is kept per browser.
  const [diagramHidden, setDiagramHidden] = useDiagramHidden();
  const navigate = useNavigate();
  const [flow, setFlow] = useState<Flow | null>(null);
  usePageTitle(flow?.name);
  const canWrite = flow?.can_edit ?? false;
  const [templates, setTemplates] = useState<FlowTemplate[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // US-303/2005: which node drawer is open ("new" = Add node); `focus` jumps to its connections.
  const [nodeDialog, setNodeDialog] = useState<FlowNode | "new" | null>(null);
  const [nodeFocus, setNodeFocus] = useState<"connections" | undefined>(undefined);
  const onFlow = (f: Flow, message: string) => {
    setFlow(f);
    setNotice(message);
  };
  // Drags run from the diagram itself; the drawer has its own calls so its warnings show inside it.
  const moves = useNodeCalls(onFlow);
  const dialogCalls = useNodeCalls(onFlow);
  const connectCalls = useNodeCalls(onFlow);

  function openNode(target: FlowNode | "new", focus?: "connections") {
    for (const c of [dialogCalls, connectCalls]) {
      c.cancel();
      c.clearError();
    }
    setNodeFocus(focus);
    setNodeDialog(target);
  }
  // US-304: a hop in the diagram opens its grid below (the hop is kept in the URL).
  const [params, setParams] = useSearchParams();
  const impactOrigin = useImpactOrigin();
  const mappingsHeading = useRef<HTMLHeadingElement>(null);
  const openHop = (targetNodeId: string, sourceNodeId?: string) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("hop", targetNodeId);
        if (sourceNodeId) next.set("src", sourceNodeId);
        else next.delete("src");
        next.delete("mapping");
        return next;
      },
      { replace: true },
    );
    mappingsHeading.current?.scrollIntoView({ block: "start" });
    mappingsHeading.current?.focus({ preventScroll: true });
  };
  // US-1601/2005: a drag on the diagram connects two nodes and opens the new hop's grid.
  const connectNodes = (sourceId: string, targetId: string) => {
    if (!flow) return;
    const name = (id: string) => {
      const n = flow.nodes.find((x) => x.id === id);
      return n ? nodeName(n) : "node";
    };
    void moves
      .run(edgeApi.add(flow.id, { source_node_id: sourceId, target_node_id: targetId }), `Connected ${name(sourceId)} to ${name(targetId)}.`)
      .then((ok) => ok && openHop(targetId, sourceId));
  };
  // US-405: bumped after each grid save so the Open questions list reloads.
  const [mappingSaves, setMappingSaves] = useState(0);
  const onMappingSaved = useCallback(() => setMappingSaves((n) => n + 1), []);
  const onCounts = useCallback(
    (targetNodeId: string, mapped: number, notNeeded: number, total: number, sourceNodeId?: string) => {
      setFlow((f) => {
        if (!f) return f;
        const hop = f.hops.find(
          (h) =>
            h.target_node_id === targetNodeId &&
            (!sourceNodeId || h.source_node_id === sourceNodeId),
        );
        if (
          !hop ||
          (hop.mapped === mapped &&
            hop.not_needed === notNeeded &&
            hop.total === total)
        )
          return f;
        const percent = completeness(mapped + notNeeded, total);
        return {
          ...f,
          hops: f.hops.map((h) =>
            h === hop
              ? { ...h, mapped, not_needed: notNeeded, total, percent }
              : h,
          ),
        };
      });
    },
    [],
  );

  const editingNode =
    nodeDialog === "new" || nodeDialog === null
      ? null
      : (flow?.nodes.find((n) => n.id === nodeDialog.id) ?? null);

  useEffect(() => {
    let current = true;
    Promise.all([
      api<Flow>(`/flows/${flowId}`),
      api<FlowTemplate[]>("/flows/templates"),
    ]).then(
      ([f, t]) => {
        if (!current) return;
        setFlow(f);
        setTemplates(t);
        if (arrival?.created || arrival?.clonedFrom) {
          setNotice(
            arrival.clonedFrom
              ? `Cloned ${arrival.clonedFrom} as ${f.name} in ${f.project_name}.`
              : `Created ${f.name}.`,
          );
          // Drop the flag from history so a reload doesn't announce it again.
          navigate(".", { replace: true, state: null });
        }
      },
      (e) => current && setLoadError(e),
    );
    return () => {
      current = false;
    };
  }, [flowId, arrival, navigate]);

  const drawn = flow ? diagramEdges(flow) : [];
  const unconnected = flow ? unconnectedNodes(flow.nodes, drawn) : [];
  const shownHop = flow ? selectedHop(flow.nodes, params.get("hop"), flowEdges(flow), params.get("src")) : undefined;
  const hopChoices = flow && diagramHidden ? hopOptions(flow) : [];

  if (isMissing(loadError)) return <MissingPage />;

  return (
    <div className="page page--wide page--flow">
      <BackToImpact />
      <nav aria-label="Breadcrumb" className="crumbs">
        <Link to="/projects">Projects</Link>
        <span aria-hidden>›</span>
        {flow ? (
          <Link to={projectUrl(flow.project_id, impactOrigin)}>{flow.project_name}</Link>
        ) : (
          <span>…</span>
        )}
        <span aria-hidden>›</span>
        <span aria-current="page">{flow?.name ?? "…"}</span>
      </nav>

      {loadError !== null && (
        <p className="alert alert--error" role="alert">
          {errorText(loadError)}
        </p>
      )}

      {flow && (
        <header className="page__head page__head--row flow-head">
          <h1>{flow.name}</h1>
          <div className="actions">
            <Link to={lineageUrl("flow", flow.id)} className="btn btn--secondary btn--sm">
              <Waypoints aria-hidden size={16} />
              Lineage graph
            </Link>
            <Link to={`/flows/${flow.id}/impact`} className="btn btn--secondary btn--sm">
              Impact report
            </Link>
            <DropMenu
              label="Export"
              summary={
                <>
                  Export
                  <ChevronDown aria-hidden size={16} />
                </>
              }
            >
              <a href={`/api/flows/${flow.id}/export.xlsx`} download className="menu__item">
                One sheet per step
              </a>
              <a
                href={`/api/flows/${flow.id}/end-to-end.xlsx`}
                download
                className="menu__item"
                title="One Excel sheet: every final target field with its sources and rules back to the first node"
              >
                End-to-end on one sheet
              </a>
            </DropMenu>
            {canWrite && (
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                onClick={() => setCloning(true)}
              >
                Clone flow
              </button>
            )}
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => setEditing(true)}
            >
              {canWrite ? "Edit flow" : "Flow details"}
            </button>
          </div>
          <div className="page__meta">
            <span>Scenario: {scenarioLabel(flow.scenario, templates)}</span>
            <span className="tag">{FLOW_STATUS_LABEL[flow.status]}</span>
            <MyRole role={flow.my_role} />
            {flow.nodes.length > 1 && (
              <OpenQuestions
                flowId={flow.id}
                nodes={flow.nodes}
                edges={flow.edges}
                canWrite={canWrite}
                // Node moves, relinks and removals can delete mappings too.
                refresh={`${mappingSaves}:${flow.nodes.map((n) => `${n.id}@${n.dataset_id}`).join()}`}
              />
            )}
          </div>
          {flow.description && (
            // US-2004: one line here; the full text is in "Edit flow" / "Flow details".
            <p className="page__lede flow-head__lede" title={flow.description}>
              {flow.description}
            </p>
          )}
        </header>
      )}

      <div role="status" aria-live="polite">
        {notice && <p className="alert alert--ok">{notice}</p>}
      </div>

      {flow && (
        <section aria-labelledby="nodes-heading" className="stack stack--tight flow-strip">
          <div className="section-head">
            <div className="flow-strip__title">
              <h2 id="nodes-heading" className="section-title">
                Nodes
              </h2>
              {flow.nodes.length > 0 && (
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  aria-expanded={!diagramHidden}
                  aria-controls="flow-diagram"
                  onClick={() => setDiagramHidden(!diagramHidden)}
                >
                  {diagramHidden ? <ChevronDown aria-hidden size={16} /> : <ChevronUp aria-hidden size={16} />}
                  {diagramHidden ? "Show diagram" : "Hide diagram"}
                </button>
              )}
              {diagramHidden && flow.nodes.length > 0 && (
                <span className="muted flow-strip__summary">{diagramSummary(flow)}</span>
              )}
              {diagramHidden && hopChoices.length > 1 && (
                // The folded diagram's hop buttons are gone: this keeps every hop one pick away.
                <label className="flow-strip__hop">
                  <span>Hop</span>
                  <select
                    value={shownHop ? `${shownHop[0].id}>${shownHop[1].id}` : ""}
                    onChange={(e) => {
                      const [src, dst] = e.target.value.split(">");
                      if (src && dst) openHop(dst, src);
                    }}
                  >
                    {hopChoices.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {canWrite && (
              <div className="actions">
                {flow.nodes.length >= 2 && !diagramHidden && (
                  <span className="muted flow-strip__summary">Drag from a node's dot onto another node to connect.</span>
                )}
                {diagramHidden && flow.nodes.length > 0 && (
                  // The folded diagram's cards are gone: this keeps every node's drawer one pick away.
                  <select
                    className="flow-strip__pick"
                    aria-label="Edit a node"
                    value=""
                    onChange={(e) => {
                      const n = flow.nodes.find((x) => x.id === e.target.value);
                      if (n) openNode(n);
                    }}
                  >
                    <option value="">Edit node…</option>
                    {flow.nodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.position}. {nodeName(n)}
                        {n.label ? ` (${n.label})` : ""}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  onClick={() => openNode("new")}
                >
                  Add node
                </button>
              </div>
            )}
          </div>
          {moves.error && (
            <p className="alert alert--error" role="alert">
              {moves.error}
            </p>
          )}
          {moves.pending && (
            <MappingWarning
              detail={moves.pending.detail}
              busy={moves.busy}
              onConfirm={() => void moves.confirm()}
              onCancel={moves.cancel}
            />
          )}
          {unconnected.length > 0 && (
            <p className="alert alert--warn" role="status">
              <strong>
                {unconnected.length === 1 ? "1 node isn't connected." : `${unconnected.length} nodes aren't connected.`}
              </strong>{" "}
              Nothing can be mapped into or out of {unconnected.length === 1 ? "it" : "them"}, and{" "}
              {unconnected.length === 1 ? "it doesn't" : "they don't"} count toward completeness. Connect{" "}
              {unconnected.length === 1 ? "it" : "them"} or remove {unconnected.length === 1 ? "it" : "them"}:{" "}
              {unconnected.map((n) => (n.label ? `${nodeName(n)} (${n.label})` : nodeName(n))).join(", ")}.
            </p>
          )}
          {flow.nodes.length === 0 ? (
            <div className="empty">
              <p>This flow has no nodes yet.</p>
            </div>
          ) : (
            <div id="flow-diagram" className="flow-strip__diagram" hidden={diagramHidden}>
              <NodeChain
                nodes={flow.nodes}
                edges={drawn}
                unconnected={new Set(unconnected.map((n) => n.id))}
                openNodeId={editingNode?.id}
                edit={
                  canWrite
                    ? {
                        onOpen: openNode,
                        onConnect: connectNodes,
                        busy: moves.busy || moves.pending !== null,
                      }
                    : undefined
                }
                hops={{
                  counts: flow.hops,
                  // The hop whose grid is open, so a missing or stale `src` never highlights another.
                  selected: shownHop?.[1].id,
                  selectedSource: shownHop?.[0].id,
                  onOpen: openHop,
                }}
              />
            </div>
          )}
        </section>
      )}

      {flow && (
        <MappingSection
          ref={mappingsHeading}
          flow={flow}
          canWrite={canWrite}
          onCounts={onCounts}
          onSaved={onMappingSaved}
          onNotes={(f) => onFlow(f, "Saved the filter and join notes.")}
        />
      )}

      <Dialog
        open={flow !== null && (nodeDialog === "new" || editingNode !== null)}
        variant="drawer"
        title={
          nodeDialog === "new"
            ? "Add node"
            : `Node ${editingNode?.position ?? ""}`
        }
        onClose={() => setNodeDialog(null)}
        recordKey={editingNode ? `${editingNode.id}:${editingNode.position}` : "new"}
      >
        {flow && (nodeDialog === "new" || editingNode) && (
          <div className="stack">
            <NodeForm
              key={editingNode?.id ?? "new"}
              flow={flow}
              node={editingNode}
              calls={dialogCalls}
              onDone={() => setNodeDialog(null)}
            />
            {editingNode && flow && (
              <NodeConnections flow={flow} node={editingNode} calls={connectCalls} focus={nodeFocus === "connections"} />
            )}
            {editingNode && (
              <RemoveNode
                node={editingNode}
                calls={dialogCalls}
                onDone={() => setNodeDialog(null)}
              />
            )}
          </div>
        )}
      </Dialog>

      <Dialog
        open={cloning && flow !== null}
        variant="drawer"
        title={`Clone ${flow?.name ?? ""}`}
        onClose={() => setCloning(false)}
      >
        {flow && (
          <CloneForm
            flow={flow}
            onDone={(copy) => {
              setCloning(false);
              navigate(`/flows/${copy.id}`, {
                state: { clonedFrom: flow.name },
              });
            }}
          />
        )}
      </Dialog>

      <Dialog
        open={editing && flow !== null}
        variant="drawer"
        title={flow?.name ?? ""}
        onClose={() => setEditing(false)}
        recordKey={flow ? `${flow.id}:${flow.audit.updated_at}` : null}
      >
        {flow && (
          <div className="stack">
            <AuditStamp audit={flow.audit} />
            {canWrite ? (
              <>
                <FlowForm
                  key={flow.audit.updated_at}
                  flow={flow}
                  onDone={(f) => {
                    setFlow(f);
                    setNotice(`Saved ${f.name}.`);
                  }}
                />
                <DeleteSection
                  path={`/flows/${flow.id}`}
                  noun="flow"
                  name={flow.name}
                  warning={
                    flow.nodes.length
                      ? "Its nodes and their mappings are deleted too. Datasets and fields stay in the catalogue."
                      : undefined
                  }
                  onDeleted={() => navigate(`/projects/${flow.project_id}`)}
                />
              </>
            ) : (
              <dl className="audit">
                <div>
                  <dt>Status</dt>
                  <dd>{FLOW_STATUS_LABEL[flow.status]}</dd>
                </div>
                <div>
                  <dt>Description</dt>
                  <dd>{flow.description ?? "None"}</dd>
                </div>
              </dl>
            )}
          </div>
        )}
      </Dialog>
    </div>
  );
}

const DIAGRAM_KEY = "dmg.flow.diagramHidden";

/** US-2004: whether the flow diagram strip is folded, remembered in localStorage. */
function useDiagramHidden(): [boolean, (hidden: boolean) => void] {
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(DIAGRAM_KEY) === "true";
    } catch {
      return false;
    }
  });
  const set = (h: boolean) => {
    setHidden(h);
    try {
      if (h) localStorage.setItem(DIAGRAM_KEY, "true");
      else localStorage.removeItem(DIAGRAM_KEY);
    } catch {
      // Storage blocked: the choice lasts until the page closes.
    }
  };
  return [hidden, set];
}

/** US-2004: what the folded diagram would have shown, in one line. */
function diagramSummary(flow: Flow): string {
  const nodes = `${flow.nodes.length} ${flow.nodes.length === 1 ? "node" : "nodes"}`;
  const pairs = hopPairs(flow.nodes, flowEdges(flow));
  if (pairs.length === 0) return `${nodes}, no hops yet.`;
  const done = pairs.filter(([s, t]) => {
    const h = flow.hops.find((x) => x.source_node_id === s && x.target_node_id === t);
    return h !== undefined && hopComplete(h);
  }).length;
  return `${nodes}, ${done} of ${pairs.length} ${pairs.length === 1 ? "hop" : "hops"} complete.`;
}

/** US-2004: each hop as a picker entry, "1. A → 2. B (3 of 7 done)", for the folded diagram. */
function hopOptions(flow: Flow): { value: string; label: string }[] {
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  return hopPairs(flow.nodes, flowEdges(flow)).flatMap(([s, t]) => {
    const a = byId.get(s);
    const b = byId.get(t);
    if (!a || !b) return [];
    const h = flow.hops.find((x) => x.source_node_id === s && x.target_node_id === t);
    const state =
      !h || h.total === null ? "no dataset linked" : h.total === 0 ? "no target fields" : `${h.mapped + h.not_needed} of ${h.total} done`;
    const name = (n: FlowNode) => `${n.position}. ${n.dataset?.name ?? (n.label || n.node_type)}`;
    return [{ value: `${s}>${t}`, label: `${name(a)} → ${name(b)} (${state})` }];
  });
}

type OpenHops = ReturnType<typeof incompleteHops>;

/** US-403 AC3: why a hop isn't complete, in words. */
function openHopText({ source, target, hop }: OpenHops[number]): string {
  const name = `Hop ${source.position} to ${target.position} (${source.dataset?.name ?? source.node_type} → ${target.dataset?.name ?? target.node_type})`;
  if (!source.dataset || !target.dataset || !hop || hop.total === null)
    return `${name}: no dataset linked`;
  if (hop.total === 0) return `${name}: the target has no fields`;
  const done = hop.mapped + hop.not_needed;
  return `${name}: ${done} of ${hop.total} target fields done (${hop.percent ?? 0}%)`;
}

function FlowForm({ flow, onDone }: { flow: Flow; onDone: (f: Flow) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** US-403 AC3 / US-2104: hops still incomplete or open questions when asking for done. */
  const [openHops, setOpenHops] = useState<OpenHops | null>(null);
  const [openQs, setOpenQs] = useState<OpenQuestion[] | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim() || null;
    if (f.get("status") === "done" && flow.status !== "done" && openHops === null && openQs === null) {
      const incomplete = incompleteHops(flow.nodes, flow.hops, flowEdges(flow));
      let questions: OpenQuestion[];
      try {
        questions = await hopApi.openQuestions(flow.id);
      } catch (err) {
        setError(errorText(err));
        return;
      }
      if (incomplete.length || questions.length) {
        setOpenHops(incomplete);
        setOpenQs(questions);
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      onDone(
        await api<Flow>(`/flows/${flow.id}`, {
          method: "PATCH",
          body: {
            name: text("name") ?? "",
            description: text("description"),
            status: String(f.get("status")) as FlowStatus,
          },
        }),
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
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
      <TextField
        label="Name"
        name="name"
        required
        maxLength={128}
        defaultValue={flow.name}
        autoComplete="off"
      />
      <TextArea
        label="Description"
        name="description"
        maxLength={4000}
        defaultValue={flow.description ?? ""}
      />
      <SelectField
        label="Status"
        name="status"
        defaultValue={flow.status}
        hint="Done is a label for the team, not an approval."
        onChange={() => {
          setOpenHops(null);
          setOpenQs(null);
        }}
      >
        {(Object.keys(FLOW_STATUS_LABEL) as FlowStatus[]).map((s) => (
          <option key={s} value={s}>
            {FLOW_STATUS_LABEL[s]}
          </option>
        ))}
      </SelectField>
      {(openHops || openQs) && (
        <div className="alert alert--warn" role="alert">
          {openHops && openHops.length > 0 && (
            <>
              <p>
                {openHops.length === 1
                  ? "1 hop is not complete"
                  : `${openHops.length} hops are not complete`}
                . Every target field should be mapped or marked not needed.
              </p>
              <ul>
                {openHops.map((h) => (
                  <li key={h.target.id}>{openHopText(h)}</li>
                ))}
              </ul>
            </>
          )}
          {openQs && openQs.length > 0 && (
            <>
              <p>
                {openQs.length === 1
                  ? "1 open question is still unresolved"
                  : `${openQs.length} open questions are still unresolved`}
                :
              </p>
              <ul>
                {openQs.map((q) => {
                  const kind = q.target_type ?? "mapping";
                  const key = q.question_id ?? q.mapping_id ?? `${kind}:${q.target_label}`;
                  return (
                    <li key={key}>
                      <strong>{QUESTION_TARGET_LABELS[kind]}</strong>
                      {q.target_label || q.target_path ? ` (${q.target_label ?? q.target_path})` : ""}:{" "}
                      {q.text ?? q.note ?? "Open question"}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          <p>Mark the flow done anyway?</p>
        </div>
      )}
      <div className="actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? "Saving…" : openHops || openQs ? "Mark done anyway" : "Save changes"}
        </button>
        {(openHops || openQs) && (
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => {
              setOpenHops(null);
              setOpenQs(null);
            }}
          >
            Keep editing
          </button>
        )}
      </div>
    </form>
  );
}

/** US-305: copy the flow (nodes, dataset links, mappings) into this or another project. */
function CloneForm({
  flow,
  onDone,
}: {
  flow: Flow;
  onDone: (copy: Flow) => void;
}) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projectId, setProjectId] = useState(flow.project_id);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    editableProjects().then(
      (p) => current && setProjects(p),
      (e) => {
        if (!current) return;
        setError(errorText(e));
        setProjects([]);
      },
    );
    return () => {
      current = false;
    };
  }, []);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const name = String(f.get("name") ?? "").trim() || null;
    setBusy(true);
    setError(null);
    try {
      onDone(
        await api<Flow>(`/flows/${flow.id}/clone`, {
          method: "POST",
          body: { project_id: String(f.get("project")), name },
        }),
      );
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  const mappings = flow.hops.reduce((n, h) => n + h.mapped + h.not_needed, 0);
  return (
    <form className="stack" onSubmit={submit}>
      <p>
        Copies {flow.nodes.length} node{flow.nodes.length === 1 ? "" : "s"} with
        their datasets and {mappings} mapping{mappings === 1 ? "" : "s"}, with
        their transformations, plus the filter and join notes. The copy uses the same catalogue fields and
        starts as a draft.
      </p>
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      <SelectField
        label="Project"
        name="project"
        value={projectId}
        onChange={(e) => setProjectId(e.target.value)}
        disabled={projects === null}
      >
        {projects?.length ? (
          projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))
        ) : (
          <option value={flow.project_id}>{flow.project_name}</option>
        )}
      </SelectField>
      <TextField
        label="Name"
        name="name"
        maxLength={128}
        autoComplete="off"
        hint={`Leave empty to use "${flow.name}", or "${flow.name} (copy)" if that name is taken in the project.`}
      />
      <div className="actions">
        <button
          type="submit"
          className="btn btn--primary"
          disabled={busy || projects === null}
        >
          {busy ? "Cloning…" : "Clone flow"}
        </button>
      </div>
    </form>
  );
}
