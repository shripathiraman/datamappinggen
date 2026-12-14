import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { api, errorText } from "../api/client";
import { FLOW_STATUS_LABEL, type Flow, type FlowStatus, type FlowTemplate } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { AuditStamp } from "../components/AuditStamp";
import { DeleteSection } from "../components/Catalogue";
import { Dialog } from "../components/Dialog";
import { SelectField, TextArea, TextField } from "../components/Field";
import { NodeChain } from "../components/NodeChain";
import { scenarioLabel } from "../api/flows";

/** US-302: one flow and its node chain. Editing nodes arrives with US-303. */
export function FlowPage() {
  const { flowId = "" } = useParams();
  return <FlowDetail key={flowId} flowId={flowId} />;
}

function FlowDetail({ flowId }: { flowId: string }) {
  const { canWrite } = useAuth();
  const location = useLocation();
  // Arrived from "New flow": say so once, then forget it.
  const [justCreated] = useState(() => Boolean((location.state as { created?: boolean } | null)?.created));
  const navigate = useNavigate();
  const [flow, setFlow] = useState<Flow | null>(null);
  const [templates, setTemplates] = useState<FlowTemplate[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    Promise.all([api<Flow>(`/flows/${flowId}`), api<FlowTemplate[]>("/flows/templates")]).then(
      ([f, t]) => {
        if (!current) return;
        setFlow(f);
        setTemplates(t);
        if (justCreated) {
          setNotice(`Created ${f.name}.`);
          // Drop the flag from history so a reload doesn't announce it again.
          navigate(".", { replace: true, state: null });
        }
      },
      (e) => current && setLoadError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, [flowId, justCreated, navigate]);

  return (
    <div className="page">
      <nav aria-label="Breadcrumb" className="crumbs">
        <Link to="/projects">Projects</Link>
        <span aria-hidden>›</span>
        {flow ? <Link to={`/projects/${flow.project_id}`}>{flow.project_name}</Link> : <span>…</span>}
        <span aria-hidden>›</span>
        <span aria-current="page">{flow?.name ?? "…"}</span>
      </nav>

      {loadError && (
        <p className="alert alert--error" role="alert">
          {loadError}
        </p>
      )}

      {flow && (
        <header className="page__head page__head--row">
          <div>
            <h1>{flow.name}</h1>
            <p className="page__meta">
              <span>Scenario: {scenarioLabel(flow.scenario, templates)}</span>
              <span className="tag">{FLOW_STATUS_LABEL[flow.status]}</span>
            </p>
            {flow.description && <p className="page__lede">{flow.description}</p>}
          </div>
          <button type="button" className="btn btn--secondary" onClick={() => setEditing(true)}>
            {canWrite ? "Edit flow" : "Flow details"}
          </button>
        </header>
      )}

      <div role="status" aria-live="polite">
        {notice && <p className="alert alert--ok">{notice}</p>}
      </div>

      {flow && (
        <section aria-labelledby="nodes-heading" className="stack stack--tight">
          <h2 id="nodes-heading" className="section-title">
            Nodes
          </h2>
          {flow.nodes.length === 0 ? (
            <div className="empty">
              <p>This flow has no nodes yet.</p>
            </div>
          ) : (
            <NodeChain nodes={flow.nodes} />
          )}
        </section>
      )}

      <Dialog open={editing && flow !== null} title={flow?.name ?? ""} onClose={() => setEditing(false)}>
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
                  warning={flow.nodes.length ? "Its nodes and their mappings are deleted too. Datasets and fields stay in the catalogue." : undefined}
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

function FlowForm({ flow, onDone }: { flow: Flow; onDone: (f: Flow) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim() || null;
    setBusy(true);
    setError(null);
    try {
      onDone(
        await api<Flow>(`/flows/${flow.id}`, {
          method: "PATCH",
          body: { name: text("name") ?? "", description: text("description"), status: String(f.get("status")) as FlowStatus },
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
      <TextField label="Name" name="name" required maxLength={128} defaultValue={flow.name} autoComplete="off" />
      <TextArea label="Description" name="description" maxLength={4000} defaultValue={flow.description ?? ""} />
      <SelectField label="Status" name="status" defaultValue={flow.status} hint="Done is a label for the team, not an approval.">
        {(Object.keys(FLOW_STATUS_LABEL) as FlowStatus[]).map((s) => (
          <option key={s} value={s}>
            {FLOW_STATUS_LABEL[s]}
          </option>
        ))}
      </SelectField>
      <div className="actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? "Saving…" : "Save changes"}
        </button>
      </div>
    </form>
  );
}
