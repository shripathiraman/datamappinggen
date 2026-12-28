import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  ChevronDown,
  Database,
  FileSpreadsheet,
  FolderPlus,
  Globe,
  HelpCircle,
  MonitorSmartphone,
  Search,
  Sparkles,
  Upload,
} from "lucide-react";
import { Link, useNavigate } from "react-router";
import { api, errorText } from "../api/client";
import { editableProjects } from "../api/projects";
import { FLOW_STATUS_LABEL, type Flow, type Project, type SampleDataStatus, type WorkspaceSummary } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { Dialog } from "../components/Dialog";
import { NoProjects } from "../components/Empty";
import { SelectField, TextField } from "../components/Field";
import { flowUrl } from "../routes";
import { usePageTitle } from "../components/usePageTitle";

const SCENARIOS = [
  { scenario: 1, icon: MonitorSmartphone, title: "Screen to API to database", example: "Order screen → POST /orders → orders table" },
  { scenario: 2, icon: ArrowRightLeft, title: "App to app", example: "CRM customer → billing account" },
  { scenario: 3, icon: Database, title: "Source to warehouse to target", example: "ERP → DWH staging → reporting mart" },
  { scenario: 4, icon: FileSpreadsheet, title: "Database to database", example: "Legacy policy DB → new policy DB" },
  { scenario: 5, icon: Globe, title: "API to API", example: "Partner webhook → internal events API" },
] as const;

const fmtDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/** US-1901: Role- and state-aware Workspace command center. */
export function HomePage() {
  usePageTitle("Workspace");
  const { user, canWrite, isAdmin } = useAuth();
  const navigate = useNavigate();
  const [summary, setSummary] = useState<WorkspaceSummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sampleBusy, setSampleBusy] = useState(false);
  const [sampleFeedback, setSampleFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  // Scenario starter dialog state
  const [starterScenario, setStarterScenario] = useState<number | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [targetProjectId, setTargetProjectId] = useState("");
  const [flowName, setFlowName] = useState("");
  const [starterBusy, setStarterBusy] = useState(false);
  const [starterError, setStarterError] = useState<string | null>(null);

  const loadWorkspace = useCallback(() => {
    api<WorkspaceSummary>("/workspace").then(
      (data) => {
        setSummary(data);
        setLoadError(null);
      },
      (err) => setLoadError(errorText(err)),
    );
  }, []);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  async function changeSampleData(method: "POST" | "DELETE", path = "/projects/sample-data") {
    setSampleBusy(true);
    setSampleFeedback(null);
    try {
      const status = await api<SampleDataStatus>(path, { method });
      setConfirmRemove(false);
      setSampleFeedback({
        kind: "ok",
        text:
          method === "DELETE"
            ? "Sample projects removed."
            : path.endsWith("/datamappinggen")
              ? "DataMappingGen sample project loaded."
              : "Sample projects loaded.",
      });
      setSummary((prev) => (prev ? { ...prev, sample_data: status } : prev));
      loadWorkspace();
    } catch (error) {
      setSampleFeedback({ kind: "error", text: errorText(error) });
    } finally {
      setSampleBusy(false);
    }
  }

  async function openScenarioStarter(scenarioNum: number, title: string) {
    setStarterError(null);
    setFlowName(title);
    setStarterScenario(scenarioNum);
    try {
      const list = await editableProjects();
      setProjects(list);
      setTargetProjectId(list[0]?.id ?? "");
    } catch (err) {
      setStarterError(errorText(err));
    }
  }

  async function submitScenarioStarter(e: FormEvent) {
    e.preventDefault();
    if (!starterScenario) return;
    if (!targetProjectId) {
      navigate("/projects?create=1");
      return;
    }
    setStarterBusy(true);
    setStarterError(null);
    try {
      const created = await api<Flow>(`/projects/${targetProjectId}/flows`, {
        method: "POST",
        body: { name: flowName.trim(), scenario: starterScenario },
      });
      setStarterScenario(null);
      navigate(flowUrl(created.id));
    } catch (err) {
      setStarterError(errorText(err));
    } finally {
      setStarterBusy(false);
    }
  }

  const greetingName = user?.display_name?.trim() || user?.username || "there";
  const counts = summary?.counts;
  const sampleStatus = summary?.sample_data ?? null;
  const showSamplePanel = isAdmin && summary !== null && sampleStatus?.enabled !== false;
  const hasRealProjects = (counts?.non_sample_projects ?? 0) >= 1;

  const firstDriftDataset = summary?.attention_drift_datasets[0];

  const sampleControls = (
    <>
      <p className="muted">
        Seed the five BlueHarbor Retail projects or DataMappingGen&apos;s own UI → API → DB reference project.
      </p>
      <div className="actions actions--start">
        <button
          type="button"
          className="btn btn--primary"
          disabled={sampleBusy || Boolean(sampleStatus?.blueharbor_loaded)}
          onClick={() => void changeSampleData("POST")}
        >
          Load sample data
        </button>
        <button
          type="button"
          className="btn btn--secondary"
          disabled={sampleBusy || Boolean(sampleStatus?.self_sample_loaded)}
          onClick={() => void changeSampleData("POST", "/projects/sample-data/datamappinggen")}
        >
          Load DataMappingGen sample
        </button>
        <button
          type="button"
          className="btn btn--danger"
          disabled={sampleBusy || !sampleStatus?.loaded}
          onClick={() => setConfirmRemove(true)}
        >
          Remove sample data
        </button>
      </div>
      {sampleFeedback && (
        <p
          className={sampleFeedback.kind === "ok" ? "alert alert--ok" : "alert alert--error"}
          role={sampleFeedback.kind === "ok" ? "status" : "alert"}
        >
          {sampleFeedback.text}
        </p>
      )}
    </>
  );

  return (
    <div className="page">
      <header className="page__head">
        <h1>Welcome, {greetingName}</h1>
        <p className="page__lede">
          {canWrite
            ? "Track mapping progress, resolve open questions, and jump back into active flows."
            : "You have read-only access. Inspect mapping progress, search the catalogue, and export lineage or impact reports."}
        </p>
      </header>

      {loadError && (
        <p className="alert alert--error" role="alert">
          {loadError}
        </p>
      )}

      {/* Role-tailored Quick Actions */}
      <section aria-label="Quick actions" className="workspace-actions">
        {canWrite ? (
          <>
            <Link to="/projects?create=1" className="btn btn--primary">
              <FolderPlus aria-hidden size={18} />
              New project
            </Link>
            <Link to="/import" className="btn btn--secondary">
              <Upload aria-hidden size={18} />
              Import spreadsheet
            </Link>
            <Link to="/catalogue" className="btn btn--secondary">
              <Database aria-hidden size={18} />
              Browse catalogue
            </Link>
            <Link to="/impact" className="btn btn--secondary">
              <Sparkles aria-hidden size={18} />
              Impact report
            </Link>
            <Link to="/search" className="btn btn--secondary">
              <Search aria-hidden size={18} />
              Global search
            </Link>
          </>
        ) : (
          <>
            <Link to="/search" className="btn btn--primary">
              <Search aria-hidden size={18} />
              Global search
            </Link>
            <Link to="/impact" className="btn btn--secondary">
              <Sparkles aria-hidden size={18} />
              Impact report
            </Link>
            <Link to="/projects" className="btn btn--secondary">
              <FileSpreadsheet aria-hidden size={18} />
              Export project
            </Link>
          </>
        )}
      </section>

      {/* Prominent Sample Data card when no non-sample projects exist yet */}
      {showSamplePanel && !hasRealProjects && (
        <section aria-labelledby="sample-data-h" className="card stack stack--tight">
          <h2 id="sample-data-h">Sample data</h2>
          {sampleControls}
        </section>
      )}

      {/* Live KPI Strip */}
      <section aria-label="Workspace metrics" className="kpi-grid">
        <Link to="/projects" className="kpi-card">
          <span className="kpi-card__label">Projects &amp; Flows</span>
          <span className="kpi-card__value">
            {counts ? `${counts.projects} / ${counts.flows}` : "—"}
          </span>
          <span className="kpi-card__sub">
            {counts ? `${counts.flows_draft} draft · ${counts.flows_done} done` : "Loading…"}
          </span>
        </Link>

        <Link to="/projects" className="kpi-card">
          <span className="kpi-card__label">Mapping completeness</span>
          <span className="kpi-card__value">
            {counts ? (counts.completeness_percent !== null ? `${counts.completeness_percent}%` : "—") : "—"}
          </span>
          <span className="kpi-card__sub">Across all mapped hops</span>
        </Link>

        <Link to="/questions?status=unresolved" className="kpi-card">
          <span className="kpi-card__label">Open questions</span>
          <span className="kpi-card__value">{counts ? counts.open_questions : "—"}</span>
          <span className="kpi-card__sub">
            {counts && counts.open_questions > 0 ? "Needs BA or tech lead review" : "No open questions"}
          </span>
        </Link>

        <Link
          to={firstDriftDataset ? `/datasets/${firstDriftDataset.dataset_id}` : "/impact"}
          className="kpi-card"
        >
          <span className="kpi-card__label">Schema drift</span>
          <span className="kpi-card__value">{counts ? counts.drift_fields : "—"}</span>
          <span className="kpi-card__sub">
            {counts && counts.drift_fields > 0 ? "Fields missing in source" : "Catalogue in sync"}
          </span>
        </Link>
      </section>

      {/* Continue working + Attention needed */}
      <div className="workspace-grid">
        <section aria-labelledby="recent-flows-h" className="stack stack--tight">
          <h2 id="recent-flows-h" className="section-title">
            Continue working
          </h2>
          {summary && summary.recent_flows.length === 0 ? (
            <div className="empty">
              {summary.counts.projects === 0 ? (
                <NoProjects />
              ) : (
                <p>
                  No flows yet.{" "}
                  {canWrite
                    ? "Pick a scenario below or create a project to start mapping."
                    : "Flows will appear here once an editor creates them."}
                </p>
              )}
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <caption className="sr-only">Recently updated flows</caption>
                <thead>
                  <tr>
                    <th scope="col">Flow</th>
                    <th scope="col">Project</th>
                    <th scope="col">Status</th>
                    <th scope="col">Complete</th>
                    <th scope="col">Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {(summary?.recent_flows ?? []).map((flow) => (
                    <tr key={flow.id}>
                      <td>
                        <Link to={flowUrl(flow.id)} className="table__link">
                          {flow.name}
                        </Link>
                      </td>
                      <td className="muted">{flow.project_name}</td>
                      <td>
                        <span className={`status status--${flow.status}`}>
                          {FLOW_STATUS_LABEL[flow.status]}
                        </span>
                      </td>
                      <td className="table__num">
                        {flow.completeness_percent !== null ? `${flow.completeness_percent}%` : "—"}
                      </td>
                      <td className="muted">{fmtDate.format(new Date(flow.updated_at))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section aria-labelledby="attention-h" className="stack stack--tight">
          <h2 id="attention-h" className="section-title">
            Attention needed
          </h2>
          {summary &&
          summary.attention_open_questions.length === 0 &&
          summary.attention_drift_datasets.length === 0 ? (
            <div className="empty">
              <p>All clear — no open questions or schema drift detected.</p>
            </div>
          ) : (
            <ul className="attention-list">
              {(summary?.attention_open_questions ?? []).map((item) => (
                <li key={`oq-${item.flow_id}`} className="attention-item">
                  <div className="attention-item__meta">
                    <Link to={flowUrl(item.flow_id)} className="table__link">
                      <HelpCircle aria-hidden size={14} style={{ verticalAlign: "text-bottom", marginRight: 6 }} />
                      {item.flow_name}
                    </Link>
                    <span className="mono-sm">{item.project_name}</span>
                  </div>
                  <span className="status status--draft table__num">{item.count} open</span>
                </li>
              ))}
              {(summary?.attention_drift_datasets ?? []).map((ds) => (
                <li key={`drift-${ds.dataset_id}`} className="attention-item">
                  <div className="attention-item__meta">
                    <Link to={`/datasets/${ds.dataset_id}`} className="table__link">
                      <AlertTriangle aria-hidden size={14} style={{ verticalAlign: "text-bottom", marginRight: 6 }} />
                      {ds.system_name} › {ds.dataset_name}
                    </Link>
                    <span className="mono-sm">Missing in source</span>
                  </div>
                  <span className="status status--draft table__num">{ds.count} fields</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* 5-Scenario Templates */}
      <section aria-labelledby="scenarios-h" className="scenarios">
        <h2 id="scenarios-h">Mapping scenarios</h2>
        <ul>
          {SCENARIOS.map(({ scenario, icon: Icon, title, example }) => {
            const sampleMatch = summary?.scenario_sample_flows?.[String(scenario)];
            if (sampleMatch) {
              return (
                <li key={title}>
                  <Link to={flowUrl(sampleMatch.flow_id)} className="scenario-card">
                    <Icon aria-hidden size={20} />
                    <div className="scenario-card__body">
                      <div className="scenario-card__head">
                        <strong>{title}</strong>
                        <span className="status status--done">Sample</span>
                      </div>
                      <span className="mono-sm">{sampleMatch.flow_name}</span>
                    </div>
                  </Link>
                </li>
              );
            }
            if (canWrite) {
              return (
                <li key={title}>
                  <button
                    type="button"
                    className="scenario-card"
                    onClick={() => void openScenarioStarter(scenario, title)}
                  >
                    <Icon aria-hidden size={20} />
                    <div className="scenario-card__body">
                      <strong>{title}</strong>
                      <span className="mono-sm">{example}</span>
                    </div>
                  </button>
                </li>
              );
            }
            return (
              <li key={title}>
                <div className="scenario-card scenario-card--static">
                  <Icon aria-hidden size={20} />
                  <div className="scenario-card__body">
                    <strong>{title}</strong>
                    <span className="mono-sm">{example}</span>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {/* Collapsed utility footer once real projects exist */}
      {showSamplePanel && hasRealProjects && (
        <details className="utility-footer" aria-labelledby="sample-data-footer-h">
          <summary id="sample-data-footer-h">
            <span>Admin utility: Sample data</span>
            <ChevronDown aria-hidden size={16} />
          </summary>
          <div className="stack stack--tight">{sampleControls}</div>
        </details>
      )}

      {/* Confirm Remove Sample Data Dialog */}
      <Dialog
        open={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        title="Remove sample data?"
      >
        <div className="stack">
          <p>
            This removes all sample projects (BlueHarbor Retail and DataMappingGen) and any unreferenced sample
            catalogue entries. Your own projects and mappings will not be touched.
          </p>
          <div className="actions">
            <button
              type="button"
              className="btn btn--secondary"
              disabled={sampleBusy}
              onClick={() => setConfirmRemove(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--danger"
              disabled={sampleBusy}
              onClick={() => void changeSampleData("DELETE")}
            >
              Remove sample data
            </button>
          </div>
        </div>
      </Dialog>

      {/* Start flow from scenario Dialog */}
      <Dialog
        open={starterScenario !== null}
        onClose={() => setStarterScenario(null)}
        title="Start flow from scenario"
      >
        <form className="stack" onSubmit={(e) => void submitScenarioStarter(e)}>
          {starterError && (
            <p className="alert alert--error" role="alert">
              {starterError}
            </p>
          )}
          {projects.length === 0 ? (
            <p>
              Create a project first to hold this flow, then pick scenario {starterScenario} when adding your first
              flow.
            </p>
          ) : (
            <>
              <SelectField
                label="Project"
                value={targetProjectId}
                onChange={(e) => setTargetProjectId(e.target.value)}
                required
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </SelectField>
              <TextField
                label="Flow name"
                value={flowName}
                onChange={(e) => setFlowName(e.target.value)}
                required
                maxLength={128}
              />
            </>
          )}
          <div className="actions">
            <button
              type="button"
              className="btn btn--secondary"
              onClick={() => setStarterScenario(null)}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn--primary" disabled={starterBusy}>
              {projects.length === 0 ? "Go to Projects" : "Create flow"}
            </button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
