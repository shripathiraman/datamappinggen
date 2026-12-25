import { Upload } from "lucide-react";
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { errorText } from "../api/client";
import { MAX_ROWS_SHOWN, fieldImportJobUrl, type FieldImportResult, type FieldImportRow, type ImportJob, type ImportRowStatus } from "../api/imports";
import { editableProjects } from "../api/projects";
import type { Project } from "../api/types";
import { ColumnMapper, type ColumnMapperState } from "./ColumnMapper";
import { ErrorReportLink } from "./ErrorReportLink";
import { CheckboxField } from "./Field";
import { FileDropzone } from "./FileDropzone";
import { ImportProgress } from "./ImportProgress";
import { useImportJob } from "./useImportJob";

const STATUS_LABEL: Record<ImportRowStatus, string> = {
  new: "New",
  update: "Update",
  unchanged: "Unchanged",
  error: "Error",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

function summary(r: FieldImportResult): string {
  const { counts } = r;
  if (r.committed) {
    const parts = [`${plural(counts.new, "new field")}`, `${plural(counts.update, "field")} updated`];
    if (counts.error) parts.push(`${plural(counts.error, "row")} with errors skipped`);
    return `Imported: ${parts.join(", ")}.`;
  }
  const parts = [plural(counts.new, "new field"), plural(counts.update, "update"), `${counts.unchanged.toLocaleString("en-US")} unchanged`, plural(counts.error, "error")];
  return `${parts.join(", ")}.`;
}

function Creates({ result }: { result: FieldImportResult }) {
  const { systems_created: systems, datasets_created: datasets } = result;
  if (!systems.length && !datasets.length) return null;
  const verb = result.committed ? "Created" : "Will create";
  return (
    <p className="muted">
      {verb} {systems.length > 0 && <>{plural(systems.length, "system")}: {systems.join(", ")}</>}
      {systems.length > 0 && datasets.length > 0 && "; "}
      {datasets.length > 0 && <>{plural(datasets.length, "dataset")}: {datasets.join(", ")}</>}.
    </p>
  );
}

function RowNotes({ row }: { row: FieldImportRow }) {
  const notes = [...row.messages];
  if (row.status !== "error") {
    if (row.creates_system) notes.push("Creates the system");
    if (row.creates_dataset) notes.push("Creates the dataset");
    if (row.creates_parents.length) notes.push(`Creates parent ${row.creates_parents.join(", ")}`);
  }
  if (!notes.length) return null;
  if (notes.length === 1) return <>{notes[0]}</>;
  return (
    <ul className="import-rows__notes">
      {notes.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
}

interface Props {
  /** When true, rendered inside the centered wide modal (omits duplicate outer heading). */
  inModal?: boolean;
  /** US-1803: notifies the parent modal while an import commit is actively running. */
  onCommittingChange?: (committing: boolean) => void;
}

/**
 * US-502: upload an Excel or CSV file of catalogue fields, preview what each row will do,
 * then import the valid rows. The file is sent again on import and checked afresh.
 */
export function FieldImport({ inModal = false, onCommittingChange }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [createMissing, setCreateMissing] = useState(false);
  const [result, setResult] = useState<FieldImportResult | null>(null);
  const [job, setJob] = useState<ImportJob<FieldImportResult> | null>(null);
  const { run, progress, isUnmounted } = useImportJob<FieldImportResult>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);

  useEffect(() => {
    onCommittingChange?.(busy === "import");
    return () => onCommittingChange?.(false);
  }, [busy, onCommittingChange]);
  const [statusFilter, setStatusFilter] = useState<"all" | ImportRowStatus>("all");
  const [settingStale, setSettingStale] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<string>("");
  const projectSelectId = useId();
  const [mapper, setMapper] = useState<ColumnMapperState>({ options: {}, missingRequired: [], isReady: false, isStandard: false });

  useEffect(() => {
    let active = true;
    editableProjects().then(
      (list) => active && setProjects(list),
      () => active && setProjects([]),
    );
    return () => {
      active = false;
    };
  }, []);

  const onMapperChange = useCallback((state: ColumnMapperState) => {
    setMapper(state);
  }, []);

  const reset = () => {
    setResult(null);
    setJob(null);
    setError(null);
    setStatusFilter("all");
    setSettingStale(false);
  };

  async function send(preview: boolean) {
    if (!file) return;
    setBusy(preview ? "preview" : "import");
    setError(null);
    if (preview) setSettingStale(false);
    try {
      const options = mapper.isStandard ? undefined : mapper.options;
      const job = await run(fieldImportJobUrl(preview, createMissing, projectId, options), file);
      setJob(job);
      setResult(job.result);
      setStatusFilter("all");
      if (!preview) {
        setFile(null);
      }
    } catch (e) {
      if (isUnmounted(e)) return;
      setResult(null);
      setJob(null);
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  const onPreview = (e: FormEvent) => {
    e.preventDefault();
    void send(true);
  };

  const hasPreview = Boolean(result && !result.committed);
  const writable = result && !result.committed ? result.counts.new + result.counts.update : 0;
  const rows = result ? (statusFilter === "all" ? result.rows : result.rows.filter((r) => r.status === statusFilter)) : [];
  const filterTabs: { key: "all" | ImportRowStatus; label: string; count: number }[] = result
    ? [
        { key: "all", label: "All", count: result.rows.length },
        { key: "new", label: "New", count: result.counts.new },
        { key: "update", label: "Update", count: result.counts.update },
        { key: "unchanged", label: "Unchanged", count: result.counts.unchanged },
        { key: "error", label: "Errors", count: result.counts.error },
      ]
    : [];

  const content = (
    <>
      <p className="muted">
        Upload a fields file (.xlsx or .csv, up to 20 MB and 50,000 rows). You see what each row will do before anything is saved, and big files show their progress while they are checked.
      </p>
      <form className="import-upload" onSubmit={onPreview}>
        <FileDropzone
          label="Fields file"
          accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
          file={file}
          disabled={busy !== null}
          onSelect={(next) => {
            setFile(next);
            reset();
          }}
        />
        <CheckboxField
          data-no-dirty=""
          label="Create missing systems and datasets"
          hint="Uses the system_kind and dataset_kind columns. Leave unticked to report unknown names as errors."
          checked={createMissing}
          onChange={(e) => {
            setCreateMissing(e.target.checked);
            if (result && !result.committed) setSettingStale(true);
          }}
        />
        {settingStale && (
          <p className="alert alert--warn" role="status">
            Setting changed — click <strong>Re-check preview</strong> to refresh row statuses.
          </p>
        )}
        {projects.length > 0 && (
          <div className="field">
            <label htmlFor={projectSelectId}>Project (for new systems and import profiles)</label>
            <select
              id={projectSelectId}
              data-no-dirty=""
              value={projectId}
              onChange={(e) => {
                setProjectId(e.target.value);
                if (result && !result.committed) setSettingStale(true);
              }}
            >
              <option value="">None</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {file && (
          <ColumnMapper
            key={`${file.name}:${file.size}:${file.lastModified}`}
            kind="fields"
            file={file}
            projectId={projectId || null}
            importOptions={{ create_missing: createMissing }}
            onChange={onMapperChange}
          />
        )}
        <div className="actions">
          <button
            type="submit"
            className={hasPreview ? "btn btn--secondary" : "btn btn--primary"}
            disabled={!file || busy !== null || !mapper.isReady}
          >
            {busy === "preview" ? "Checking…" : hasPreview ? "Re-check preview" : "Preview"}
          </button>
        </div>
      </form>

      {progress && <ImportProgress job={progress} />}

      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}

      {result && (
        <div className="stack stack--tight">
          {!result.committed ? (
            <div className="import-commit-bar">
              <div role="status">
                <p className="import-summary">{summary(result)}</p>
                <Creates result={result} />
                {result.counts.error > 0 && writable > 0 && <p className="muted">Rows with errors are skipped.</p>}
              </div>
              <button type="button" className="btn btn--primary" disabled={busy !== null || writable === 0} onClick={() => void send(false)}>
                <Upload aria-hidden size={18} />
                {busy === "import" ? "Importing…" : writable === 0 ? "Nothing to import" : `Import ${plural(writable, "row")}`}
              </button>
            </div>
          ) : (
            <div role="status" className="alert alert--ok">
              <p>{summary(result)}</p>
              <Creates result={result} />
              <p>
                <Link to="/catalogue">Open the catalogue</Link>
              </p>
            </div>
          )}

          {job && <ErrorReportLink job={job} />}

          {result.rows.length === 0 ? (
            <p className="muted">The file has a header but no rows.</p>
          ) : (
            <>
              <div className="import-filters" role="tablist" aria-label="Filter rows by status">
                {filterTabs.map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === tab.key}
                    className={`import-filter${statusFilter === tab.key ? " is-active" : ""}`}
                    onClick={() => setStatusFilter(tab.key)}
                  >
                    {tab.label} <span className="table__num">{tab.count.toLocaleString("en-US")}</span>
                  </button>
                ))}
              </div>
              <div className="table-wrap">
                <table className="table import-rows">
                  <caption className="sr-only">{result.committed ? "Import result" : "Import preview"}, one row per row of the file</caption>
                  <thead>
                    <tr>
                      <th scope="col" className="table__num">Row</th>
                      <th scope="col">Status</th>
                      <th scope="col">System</th>
                      <th scope="col">Dataset</th>
                      <th scope="col">Path</th>
                      <th scope="col">Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, MAX_ROWS_SHOWN).map((r) => (
                      <tr key={r.row} className={r.status === "error" ? "import-rows__error" : undefined}>
                        <td className="table__num">{r.row}</td>
                        <td>
                          <span className={`import-status import-status--${r.status}`}>{STATUS_LABEL[r.status]}</span>
                        </td>
                        <td>{r.system}</td>
                        <td>{r.dataset}</td>
                        <td>
                          <code>{r.path}</code>
                        </td>
                        <td>
                          <RowNotes row={r} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {rows.length > MAX_ROWS_SHOWN && (
                <p className="muted">
                  Showing the first {MAX_ROWS_SHOWN.toLocaleString("en-US")} of {rows.length.toLocaleString("en-US")} rows.
                  {result.counts.error > 0 && " Download the rows with errors to see every rejected row."}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </>
  );

  if (inModal) return <div className="stack stack--tight">{content}</div>;
  return (
    <section className="import-template" aria-labelledby="field-import">
      <h2 id="field-import" className="section-title">
        Import catalogue fields
      </h2>
      {content}
    </section>
  );
}
