import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { api, errorText } from "../api/client";
import { fetchConnection, type DatasetConnection } from "../api/lineage";
import { editableProjects } from "../api/projects";
import type { Flow, Project, SearchResult } from "../api/types";
import { flowUrl } from "../routes";
import { CheckboxField, SelectField, TextField } from "./Field";

/**
 * US-2208: makes a new flow from one dataset to another. Columns alike by name are only suggestions:
 * nothing is mapped unless it is ticked. No existing flow changes.
 */
export function ConnectDatasets({ projectId }: { projectId?: string | null }) {
  const navigate = useNavigate();
  const [lists, setLists] = useState<{ datasets: SearchResult; projects: Project[] } | null>(null);
  const [sourceId, setSourceId] = useState("");
  const [targetId, setTargetId] = useState("");
  const [found, setFound] = useState<(DatasetConnection & { pair: string }) | null>(null);
  /** The target columns of the ticked suggestions: each target is suggested once. */
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pair = sourceId && targetId ? `${sourceId}:${targetId}` : "";
  const known = found?.pair === pair ? found : null;

  useEffect(() => {
    let current = true;
    Promise.all([api<SearchResult>("/catalogue/search?entity=dataset&limit=500"), editableProjects()]).then(
      ([datasets, projects]) => current && setLists({ datasets, projects }),
      (err: unknown) => current && setError(errorText(err)),
    );
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    if (!pair) return;
    let current = true;
    fetchConnection(sourceId, targetId).then(
      (res) => current && setFound({ ...res, pair }),
      (err: unknown) => current && setError(errorText(err)),
    );
    return () => {
      current = false;
    };
  }, [pair, sourceId, targetId]);

  const choose = (set: (id: string) => void) => (id: string) => {
    set(id);
    setTicked(new Set());
    setError(null);
  };

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const flow = await api<Flow>(`/projects/${form.get("project")}/connections`, {
        method: "POST",
        body: {
          source_dataset_id: sourceId,
          target_dataset_id: targetId,
          name: form.get("name"),
          label: form.get("label"),
          mappings: known!.suggestions
            .filter((s) => ticked.has(s.target_field_id))
            .map(({ source_field_id, target_field_id }) => ({ source_field_id, target_field_id })),
        },
      });
      navigate(flowUrl(flow.id), { state: { created: true } });
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  const datasetSelect = (label: string, value: string, set: (id: string) => void, other: string) => (
    <SelectField label={label} value={value} required disabled={!lists} onChange={(e) => choose(set)(e.target.value)}>
      <option value="">{lists ? "Choose a dataset" : "Loading…"}</option>
      {lists?.datasets.hits
        .filter((d) => d.id !== other)
        .map((d) => (
          <option key={d.id} value={d.id}>
            {d.system_name} › {d.name}
          </option>
        ))}
    </SelectField>
  );
  const suggestions = known?.suggestions ?? [];
  const allTicked = ticked.size === suggestions.length;

  return (
    <form className="stack" onSubmit={submit}>
      <p className="muted">This makes a new draft flow from one dataset to the other. Your other flows stay as they are.</p>
      {datasetSelect("From dataset", sourceId, setSourceId, targetId)}
      {datasetSelect("To dataset", targetId, setTargetId, sourceId)}
      {lists?.datasets.truncated && <p className="field__hint">Only the first 500 datasets are listed. For another one, add a flow in its project.</p>}
      <div className="stack" aria-live="polite">
        {known && known.flows.length > 0 && (
          <div className="alert alert--warn">
            <p>These datasets are already connected. Open the flow, or go on to make another one.</p>
            <ul>
              {known.flows.map((f) => (
                <li key={f.id}>
                  <Link to={flowUrl(f.id)}>{f.name}</Link> ({f.project_name})
                </li>
              ))}
            </ul>
          </div>
        )}
        {known && suggestions.length === 0 && <p className="muted">No columns have the same name. You can map them in the new flow.</p>}
        {suggestions.length > 0 && (
          <fieldset className="choice">
            <legend>Columns with the same name ({suggestions.length})</legend>
            <p className="field__hint">Tick the ones to map. The rest stays unmapped.</p>
            <CheckboxField
              label="All of them"
              checked={allTicked}
              onChange={() => setTicked(new Set(allTicked ? [] : suggestions.map((s) => s.target_field_id)))}
            />
            <div className="connect__columns">
              {suggestions.map((s) => (
                <CheckboxField
                  key={s.target_field_id}
                  label={`${s.source_path} to ${s.target_path}`}
                  checked={ticked.has(s.target_field_id)}
                  onChange={() =>
                    setTicked((was) => {
                      const now = new Set(was);
                      if (!now.delete(s.target_field_id)) now.add(s.target_field_id);
                      return now;
                    })
                  }
                />
              ))}
            </div>
          </fieldset>
        )}
      </div>
      {/* Drawn anew once the projects are here, so that the one in view is chosen. */}
      <SelectField key={String(!lists)} label="Project" name="project" required disabled={!lists} defaultValue={projectId ?? ""}>
        <option value="">Choose a project</option>
        {lists?.projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </SelectField>
      {lists?.projects.length === 0 && (
        <p className="field__hint">
          There is no project that you can change yet. <Link to="/projects">Add a project</Link> first.
        </p>
      )}
      <TextField label="Flow name (optional)" name="name" maxLength={128} autoComplete="off" hint="Left empty, it is named after the two datasets." />
      <TextField label="Connection label (optional)" name="label" maxLength={128} autoComplete="off" hint="Shown on the arrow, for example Nightly load." />
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="submit" className="btn btn--primary" disabled={busy || !known}>
          {busy ? "Connecting…" : ticked.size > 0 ? `Connect and map ${ticked.size} ${ticked.size === 1 ? "column" : "columns"}` : "Connect"}
        </button>
      </div>
    </form>
  );
}
