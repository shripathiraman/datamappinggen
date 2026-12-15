import { Upload } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, errorText } from "../api/client";
import { fieldImportUrl, type FieldImportResult, type FieldImportRow, type ImportRowStatus } from "../api/imports";
import { CheckboxField } from "./Field";

const STATUS_LABEL: Record<ImportRowStatus, string> = {
  new: "New",
  update: "Update",
  unchanged: "Unchanged",
  error: "Error",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function summary(r: FieldImportResult): string {
  const { counts } = r;
  if (r.committed) {
    const parts = [`${plural(counts.new, "new field")}`, `${plural(counts.update, "field")} updated`];
    if (counts.error) parts.push(`${plural(counts.error, "row")} with errors skipped`);
    return `Imported: ${parts.join(", ")}.`;
  }
  const parts = [plural(counts.new, "new field"), plural(counts.update, "update"), `${counts.unchanged} unchanged`, plural(counts.error, "error")];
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

/**
 * US-502: upload an Excel or CSV file of catalogue fields, preview what each row will do,
 * then import the valid rows. The file is sent again on import and checked afresh.
 */
export function FieldImport() {
  const fileId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [createMissing, setCreateMissing] = useState(false);
  const [result, setResult] = useState<FieldImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);
  const [errorsOnly, setErrorsOnly] = useState(false);

  const reset = () => {
    setResult(null);
    setError(null);
    setErrorsOnly(false);
  };

  async function send(preview: boolean) {
    if (!file) return;
    setBusy(preview ? "preview" : "import");
    setError(null);
    try {
      const r = await api<FieldImportResult>(fieldImportUrl(preview, createMissing), { method: "POST", file });
      setResult(r);
      if (!preview) {
        setFile(null);
        if (inputRef.current) inputRef.current.value = "";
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
  const rows = result ? (errorsOnly ? result.rows.filter((r) => r.status === "error") : result.rows) : [];

  return (
    <section className="import-template" aria-labelledby="field-import">
      <div>
        <h2 id="field-import" className="section-title">
          Import catalogue fields
        </h2>
        <p className="muted">
          Upload a filled-in fields template (.xlsx or .csv, up to 5 MB and 5,000 rows). You see what each row will do before anything is saved.
        </p>
      </div>
      <form className="import-upload" onSubmit={onPreview}>
        <div className="field">
          <label htmlFor={fileId}>Fields file</label>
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
          label="Create missing systems and datasets"
          hint="Uses the system_kind and dataset_kind columns. Leave unticked to report unknown names as errors."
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
            <Creates result={result} />
            {result.committed && (
              <p>
                <Link to="/catalogue">Open the catalogue</Link>
              </p>
            )}
          </div>

          {result.rows.length === 0 ? (
            <p className="muted">The file has a header but no rows.</p>
          ) : (
            <>
              {result.counts.error > 0 && (
                <CheckboxField label="Show only rows with errors" checked={errorsOnly} onChange={(e) => setErrorsOnly(e.target.checked)} />
              )}
              <div className="table-wrap">
                <table className="table import-rows">
                  <caption className="sr-only">{result.committed ? "Import result" : "Import preview"}, one row per row of the file</caption>
                  <thead>
                    <tr>
                      <th scope="col">Row</th>
                      <th scope="col">Status</th>
                      <th scope="col">System</th>
                      <th scope="col">Dataset</th>
                      <th scope="col">Path</th>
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
    </section>
  );
}
