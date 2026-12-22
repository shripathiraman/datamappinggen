import { Upload } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { errorText } from "../api/client";
import { MAX_ROWS_SHOWN, mappingImportJobUrl, type ImportJob, type MappingImportResult, type MappingImportRow, type MappingImportStatus } from "../api/imports";
import { ColumnMapper, type ColumnMapperState } from "./ColumnMapper";
import { ErrorReportLink } from "./ErrorReportLink";
import { CheckboxField } from "./Field";
import { FileDropzone } from "./FileDropzone";
import { ImportProgress } from "./ImportProgress";
import { useImportJob } from "./useImportJob";

const STATUS_LABEL: Record<MappingImportStatus, string> = {
  new: "New",
  update: "Update",
  unchanged: "Unchanged",
  skip: "Skipped",
  error: "Error",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

function summary(r: MappingImportResult): string {
  const { counts } = r;
  if (r.committed) {
    const parts = [plural(counts.new, "new mapping"), `${plural(counts.update, "mapping")} updated`];
    if (r.fields_created) parts.push(`${plural(r.fields_created, "field")} created`);
    if (counts.error) parts.push(`${plural(counts.error, "row")} with errors skipped`);
    return `Imported: ${parts.join(", ")}.`;
  }
  const parts = [plural(counts.new, "new mapping"), plural(counts.update, "update"), `${counts.unchanged.toLocaleString("en-US")} unchanged`];
  if (counts.skip) parts.push(`${counts.skip.toLocaleString("en-US")} skipped`);
  parts.push(plural(counts.error, "error"));
  const fields = r.fields_created ? ` Will create ${plural(r.fields_created, "field")}.` : "";
  return `${parts.join(", ")}.${fields}`;
}

function RowNotes({ row }: { row: MappingImportRow }) {
  const notes = [...row.messages];
  if (row.status !== "error") {
    if (row.creates_target) notes.push("Creates the target field");
    if (row.creates_fields.length) notes.push(`Creates ${row.creates_fields.join(", ")}`);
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
  flowId: string;
  sourceNodeId: string;
  targetNodeId: string;
  projectId?: string | null;
  /** Called after an import saved something, so the grid can reload. */
  onImported: () => void;
  /** US-1803: notifies the parent modal while an import commit is actively running. */
  onCommittingChange?: (committing: boolean) => void;
  /** US-1804: optional link rendered inside the green completion banner. */
  completionLink?: ReactNode;
}

/**
 * US-503: upload a mappings file (template US-501) into this hop, preview what each row will do,
 * then import the valid rows. The file is sent again on import and checked afresh.
 */
export function MappingImport({ flowId, sourceNodeId, targetNodeId, projectId = null, onImported, onCommittingChange, completionLink }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [createMissing, setCreateMissing] = useState(false);
  const [result, setResult] = useState<MappingImportResult | null>(null);
  const [job, setJob] = useState<ImportJob<MappingImportResult> | null>(null);
  const { run, progress, isUnmounted } = useImportJob<MappingImportResult>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);

  useEffect(() => {
    onCommittingChange?.(busy === "import");
    return () => onCommittingChange?.(false);
  }, [busy, onCommittingChange]);
  const [statusFilter, setStatusFilter] = useState<"all" | MappingImportStatus>("all");
  const [settingStale, setSettingStale] = useState(false);
  const [mapper, setMapper] = useState<ColumnMapperState>({ options: {}, missingRequired: [], isReady: false, isStandard: false });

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
      const job = await run(mappingImportJobUrl(flowId, sourceNodeId, targetNodeId, preview, createMissing, options), file);
      const r = job.result;
      setJob(job);
      setResult(r);
      setStatusFilter("all");
      if (!preview) {
        setFile(null);
        if (r && r.counts.new + r.counts.update > 0) onImported();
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
  const filterTabs: { key: "all" | MappingImportStatus; label: string; count: number }[] = result
    ? [
        { key: "all", label: "All", count: result.rows.length },
        { key: "new", label: "New", count: result.counts.new },
        { key: "update", label: "Update", count: result.counts.update },
        { key: "unchanged", label: "Unchanged", count: result.counts.unchanged },
        { key: "skip", label: "Skipped", count: result.counts.skip },
        { key: "error", label: "Errors", count: result.counts.error },
      ]
    : [];

  return (
    <div className="stack stack--tight">
      <p className="muted">
        Upload a filled-in mappings template (.xlsx or .csv): one row per target field of this hop. Targets the file doesn't name stay as they are, and an
        empty row never removes a saved mapping.
      </p>
      <form className="import-upload" onSubmit={onPreview}>
        <FileDropzone
          label="Mappings file"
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
          label="Create missing fields"
          hint='Adds fields the file names but the datasets lack, with data type "unknown". Leave unticked to report them as errors.'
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
        {file && (
          <ColumnMapper
            key={`${file.name}:${file.size}:${file.lastModified}`}
            kind="mappings"
            file={file}
            projectId={projectId}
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
              {completionLink && <p>{completionLink}</p>}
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
                      <th scope="col">Target</th>
                      <th scope="col">Sources</th>
                      <th scope="col">Type</th>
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
                        <td>
                          <code>{r.target_path}</code>
                        </td>
                        <td>
                          {r.source_paths.map((p, i) => (
                            <span key={`${i}:${p}`}>
                              {i > 0 && ", "}
                              <code>{p}</code>
                            </span>
                          ))}
                        </td>
                        <td>{r.transform_type ?? ""}</td>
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
    </div>
  );
}
