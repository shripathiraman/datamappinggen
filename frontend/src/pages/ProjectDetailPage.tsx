import { Download, Plus, UserPlus } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { api, errorText, isMissing } from "../api/client";
import { FLOW_STATUS_LABEL, type Flow, type FlowSummary, type FlowTemplate, type Project, type SearchResult } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { BackToImpact, useImpactOrigin } from "../components/BackToImpact";
import { Dialog } from "../components/Dialog";
import { SelectField, TextArea, TextField } from "../components/Field";
import { ChainPreview } from "../components/NodeChain";
import { MyRole } from "../components/MyRole";
import { ProjectMembers } from "../components/ProjectMembers";
import { RulesLibrary } from "../components/RulesLibrary";
import { flowUrl } from "../routes";
import { scenarioLabel } from "../api/flows";
import { MissingPage } from "./ForbiddenPage";
import { usePageTitle } from "../components/usePageTitle";

const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });


/** US-302: one project and its flows. New flows start blank or from a scenario template. */
export function ProjectDetailPage() {
  const { projectId = "" } = useParams();
  return <ProjectDetail key={projectId} projectId={projectId} />;
}

function ProjectDetail({ projectId }: { projectId: string }) {
  const [project, setProject] = useState<Project | null>(null);
  usePageTitle(project?.name);
  const canWrite = project?.can_edit ?? false;
  const [flows, setFlows] = useState<FlowSummary[] | null>(null);
  const [templates, setTemplates] = useState<FlowTemplate[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [creating, setCreating] = useState<"flow" | "rule" | "member" | null>(null);
  // Only its own drawer: another one may be open by the time that something is saved.
  const closed = (drawer: typeof creating) => setCreating((c) => (c === drawer ? null : c));
  const navigate = useNavigate();
  // Arrived from "Add project": say so once, then forget it.
  const { state } = useLocation() as { state: { created?: boolean } | null };
  const [added] = useState(state?.created ?? false);
  useEffect(() => {
    if (added) navigate(".", { replace: true, state: null });
  }, [added, navigate]);
  const impactOrigin = useImpactOrigin();

  useEffect(() => {
    let current = true;
    Promise.all([
      api<Project>(`/projects/${projectId}`),
      api<FlowSummary[]>(`/projects/${projectId}/flows`),
      api<FlowTemplate[]>("/flows/templates"),
    ]).then(
      ([p, f, t]) => {
        if (!current) return;
        setProject(p);
        setFlows(f);
        setTemplates(t);
      },
      (e) => current && setLoadError(e),
    );
    return () => {
      current = false;
    };
  }, [projectId]);

  /** US-903: the user changed their own role, so what they may do here did too. */
  function reloadProject() {
    api<Project>(`/projects/${projectId}`).then(setProject, () => navigate("/projects"));
  }

  if (isMissing(loadError)) return <MissingPage />;

  return (
    <div className="page">
      <BackToImpact />
      <nav aria-label="Breadcrumb" className="crumbs">
        <Link to="/projects">Projects</Link>
        <span aria-hidden>›</span>
        <span aria-current="page">{project?.name ?? "…"}</span>
      </nav>

      <div role="status" aria-live="polite">
        {added && project && <p className="alert alert--ok">Added {project.name}.</p>}
      </div>
      {loadError !== null && (
        <p className="alert alert--error" role="alert">
          {errorText(loadError)}
        </p>
      )}

      {project && (
        <header className="page__head page__head--row">
          <div>
            <h1>{project.name}</h1>
            <p className="page__meta">
              <MyRole role={project.my_role} />
            </p>
            {project.description && <p className="page__lede">{project.description}</p>}
          </div>
          <div className="actions">
            <a href={`/api/projects/${projectId}/export.xlsx`} download className="btn btn--secondary">
              <Download aria-hidden size={18} />
              Export .xlsx
            </a>
            {canWrite && (
              <button type="button" className="btn btn--secondary" onClick={() => setCreating("rule")}>
                <Plus aria-hidden size={18} />
                New rule
              </button>
            )}
            {project.can_manage && (
              <button type="button" className="btn btn--secondary" onClick={() => setCreating("member")}>
                <UserPlus aria-hidden size={18} />
                Add member
              </button>
            )}
            {canWrite && (
              <button type="button" className="btn btn--primary" onClick={() => setCreating("flow")}>
                <Plus aria-hidden size={18} />
                New flow
              </button>
            )}
          </div>
        </header>
      )}

      {project && flows && (
        <section aria-labelledby="flows-heading" className="stack stack--tight">
          <h2 id="flows-heading" className="section-title">
            Flows
          </h2>
          {flows.length === 0 ? (
            <div className="empty">
              <p>No flows yet.{canWrite ? " Start one from a scenario template or blank." : " An editor needs to add them."}</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <caption className="sr-only">Flows of {project.name}</caption>
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Scenario</th>
                    <th scope="col">Nodes</th>
                    <th scope="col">Status</th>
                    <th scope="col">Last changed</th>
                  </tr>
                </thead>
                <tbody>
                  {flows.map((f) => (
                    <tr key={f.id}>
                      <td>
                        <Link to={flowUrl(f.id, impactOrigin)} className="table__link">
                          {f.name}
                        </Link>
                      </td>
                      <td>{scenarioLabel(f.scenario, templates)}</td>
                      <td className="table__num">{f.node_count}</td>
                      <td>{FLOW_STATUS_LABEL[f.status]}</td>
                      <td className="muted">
                        {fmt.format(new Date(f.audit.updated_at))}
                        {f.audit.updated_by && (
                          <>
                            {" "}
                            by <code>{f.audit.updated_by.username}</code>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {project && <RulesLibrary projectId={projectId} canWrite={canWrite} adding={creating === "rule"} onAddClosed={() => closed("rule")} />}
      {project && <ProjectMembers project={project} onMyRoleChanged={reloadProject} adding={creating === "member"} onAddClosed={() => closed("member")} />}

      <Dialog open={creating === "flow"} variant="drawer" title="New flow" onClose={() => setCreating(null)}>
        {templates && <NewFlowForm projectId={projectId} templates={templates} onDone={(f) => navigate(flowUrl(f.id), { state: { created: true } })} />}
      </Dialog>
    </div>
  );
}

function NewFlowForm({ projectId, templates, onDone }: { projectId: string; templates: FlowTemplate[]; onDone: (f: Flow) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { isAdmin } = useAuth();
  const [scenario, setScenario] = useState(templates[0]?.scenario);
  const steps = templates.find((t) => t.scenario === scenario)?.node_types ?? [];
  const [datasets, setDatasets] = useState<SearchResult | null>(null);

  useEffect(() => {
    let current = true;
    // US-903: only an admin can use a system that isn't shared with the project.
    api<SearchResult>(`/catalogue/search?entity=dataset&limit=500${isAdmin ? "" : `&project_id=${projectId}`}`).then(
      (found) => current && setDatasets(found),
      (err: unknown) => current && setError(errorText(err)),
    );
    return () => {
      current = false;
    };
  }, [projectId, isAdmin]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim() || null;
    setBusy(true);
    setError(null);
    try {
      const flow = await api<Flow>(`/projects/${projectId}/flows`, {
        method: "POST",
        body: { name: text("name") ?? "", description: text("description"), scenario: scenario ?? null, dataset_ids: f.getAll("dataset").map((id) => id || null) },
      });
      onDone(flow);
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
      <TextField label="Name" name="name" required maxLength={128} hint="Unique within this project. Not case-sensitive." autoComplete="off" />
      <TextArea label="Description" name="description" maxLength={4000} />
      <fieldset className="choice templates">
        <legend>Start from</legend>
        {templates.map((t) => (
          <label key={t.scenario} className="choice__opt">
            <input type="radio" name="template" value={t.scenario} checked={t.scenario === scenario} onChange={() => setScenario(t.scenario)} />
            <span>
              <strong>
                {t.scenario}. {t.name}
              </strong>
              <ChainPreview types={t.node_types} />
            </span>
          </label>
        ))}
        <label className="choice__opt">
          <input type="radio" name="template" value="blank" checked={scenario === undefined} onChange={() => setScenario(undefined)} />
          <span>
            <strong>Blank</strong>
            <span>No nodes. Add them yourself.</span>
          </span>
        </label>
      </fieldset>
      {steps.map((type, i) => (
        <SelectField key={`${scenario}:${i}`} label={`Step ${i + 1}: ${type} dataset (optional)`} name="dataset">
          <option value="">Choose later</option>
          {datasets?.hits.map((d) => (
            <option key={d.id} value={d.id}>
              {d.system_name} › {d.name}
            </option>
          ))}
        </SelectField>
      ))}
      {steps.length > 0 && (
        <p className="field__hint">
          {isAdmin
            ? "Choosing a dataset also shares its system with this project, so that the members can see it."
            : "Only datasets of this project's systems are listed. An admin can share more systems with it."}
          {datasets?.truncated && " Only the first 500 are listed: link any other one on the flow page."}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? "Creating…" : "Create flow"}
        </button>
      </div>
    </form>
  );
}
