import { Upload } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { api, errorText } from "../api/client";
import { mappingImportUrl, type MappingImportResult, type MappingImportRow, type MappingImportStatus } from "../api/imports";
import { CheckboxField } from "./Field";

const STATUS_LABEL: Record<MappingImportStatus, string> = {
  new: "New",
  update: "Update",
  unchanged: "Unchanged",
  skip: "Skipped",
  error: "Error",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function summary(r: MappingImportResult): string {
  const { counts } = r;
  if (r.committed) {
    const parts = [plural(counts.new, "new mapping"), `${plural(counts.update, "mapping")} updated`];
    if (r.fields_created) parts.push(`${plural(r.fields_created, "field")} created`);
    if (counts.error) parts.push(`${plural(counts.error, "row")} with errors skipped`);
    return `Imported: ${parts.join(", ")}.`;
  }
  const parts = [plural(counts.new, "new mapping"), plural(counts.update, "update"), `${counts.unchanged} unchanged`];
  if (counts.skip) parts.push(`${counts.skip} skipped`);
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
  /** Called after an import saved something, so the grid can reload. */
  onImported: () => void;
}

/**
 * US-503: upload a mappings file (template US-501) into this hop, preview what each row will do,
 * then import the valid rows. The file is sent again on import and checked afresh.
 */
export function MappingImport({ flowId, sourceNodeId, targetNodeId, onImported }: Props) {
  const fileId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [createMissing, setCreateMissing] = useState(false);
  const [result, setResult] = useState<MappingImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);
  const [problemsOnly, setProblemsOnly] = useState(false);

  const reset = () => {
    setResult(null);
    setError(null);
    setProblemsOnly(false);
  };

  async function send(preview: boolean) {
    if (!file) return;
    setBusy(preview ? "preview" : "import");
    setError(null);
    try {
      const r = await api<MappingImportResult>(mappingImportUrl(flowId, sourceNodeId, targetNodeId, preview, createMissing), { method: "POST", file });
      setResult(r);
      if (!preview) {
        setFile(null);
        if (inputRef.current) inputRef.current.value = "";
        if (r.counts.new + r.counts.update > 0) onImported();
      }
    } catch (e) {
      setResult(null);
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }

  const onPreview = (e: FormEvent) => {
    e.preventDefault();
    void send(true);
  };

  const writable = result && !result.committed ? result.counts.new + result.counts.update : 0;
  const rows = result ? (problemsOnly ? result.rows.filter((r) => r.status === "error" || r.status === "skip") : result.rows) : [];

  return (
    <div className="stack stack--tight">
      <p className="muted">
        Upload a filled-in mappings template (.xlsx or .csv): one row per target field of this hop. Targets the file doesn't name stay as they are, and an
        empty row never removes a saved mapping.
      </p>
      <form className="import-upload" onSubmit={onPreview}>
        <div className="field">
          <label htmlFor={fileId}>Mappings file</label>
          <input
            id={fileId}
            ref={inputRef}
            type="file"
            accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              reset();
            }}
          />
        </div>
        <CheckboxField
          label="Create missing fields"
          hint='Adds fields the file names but the datasets lack, with data type "unknown". Leave unticked to report them as errors.'
          checked={createMissing}
          onChange={(e) => {
            setCreateMissing(e.target.checked);
            if (result && !result.committed) reset();
          }}
        />
        <div className="actions actions--start">
          <button type="submit" className="btn btn--secondary" disabled={!file || busy !== null}>
            {busy === "preview" ? "Checking…" : "Preview"}
          </button>
        </div>
      </form>

      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}

      {result && (
        <div className="stack stack--tight">
          <div role="status" className={result.committed ? "alert alert--ok" : undefined}>
            <p className={result.committed ? undefined : "import-summary"}>{summary(result)}</p>
          </div>

          {result.rows.length === 0 ? (
            <p className="muted">The file has a header but no rows.</p>
          ) : (
            <>
              {result.counts.error + result.counts.skip > 0 && (
                <CheckboxField label="Show only rows with errors or skipped" checked={problemsOnly} onChange={(e) => setProblemsOnly(e.target.checked)} />
              )}
              <div className="table-wrap">
                <table className="table import-rows">
                  <caption className="sr-only">{result.committed ? "Import result" : "Import preview"}, one row per row of the file</caption>
                  <thead>
                    <tr>
                      <th scope="col">Row</th>
                      <th scope="col">Status</th>
                      <th scope="col">Target</th>
                      <th scope="col">Sources</th>
                      <th scope="col">Type</th>
                      <th scope="col">Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.row} className={r.status === "error" ? "import-rows__error" : undefined}>
                        <td>{r.row}</td>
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
            </>
          )}

          {!result.committed && (
            <div className="actions actions--start">
              <button type="button" className="btn btn--primary" disabled={busy !== null || writable === 0} onClick={() => void send(false)}>
                <Upload aria-hidden size={18} />
                {busy === "import" ? "Importing…" : writable === 0 ? "Nothing to import" : `Import ${plural(writable, "row")}`}
              </button>
              {result.counts.error > 0 && writable > 0 && <p className="muted">Rows with errors are skipped.</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
