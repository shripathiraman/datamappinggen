import { useId, useState, type ChangeEvent } from "react";
import {
  applySchema,
  inspectSchema,
  previewSchema,
  type OpenApiOperationOption,
  type SchemaApplyResponse,
  type SchemaFieldDiff,
  type SchemaImportRequest,
  type SchemaInspectResponse,
  type SchemaPreviewResponse,
} from "../api/apiSchema";
import { errorText } from "../api/client";
import { Dialog } from "./Dialog";
import { SelectField, TextArea } from "./Field";
import { Tabs } from "./Tabs";

interface Props {
  open: boolean;
  datasetId: string;
  onClose: () => void;
  onApplied: (res: SchemaApplyResponse) => void;
}

export function SchemaImportDialog({ open, datasetId, onClose, onApplied }: Props) {
  return (
    <Dialog open={open} title="Import API schema" onClose={onClose} wide>
      {open && <SchemaImportForm datasetId={datasetId} onClose={onClose} onApplied={onApplied} />}
    </Dialog>
  );
}

function SchemaImportForm({
  datasetId,
  onClose,
  onApplied,
}: {
  datasetId: string;
  onClose: () => void;
  onApplied: (res: SchemaApplyResponse) => void;
}) {
  const fileInputId = useId();
  const [sampleJson, setSampleJson] = useState("");
  const [specContent, setSpecContent] = useState("");
  const [inspected, setInspected] = useState<SchemaInspectResponse | null>(null);
  const [selectedOpIdx, setSelectedOpIdx] = useState(0);
  const [selectedBodyId, setSelectedBodyId] = useState("");

  const [lastRequest, setLastRequest] = useState<SchemaImportRequest | null>(null);
  const [preview, setPreview] = useState<SchemaPreviewResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedOp: OpenApiOperationOption | undefined = inspected?.operations[selectedOpIdx];

  async function runPreview(req: SchemaImportRequest) {
    setError(null);
    setBusy(true);
    try {
      const res = await previewSchema(datasetId, req);
      setPreview(res);
      setLastRequest(req);
    } catch (e) {
      setPreview(null);
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleInspect(text: string) {
    setError(null);
    setPreview(null);
    setInspected(null);
    if (!text.trim()) {
      setError("Paste or upload an OpenAPI 3.x or JSON Schema document.");
      return;
    }
    setBusy(true);
    try {
      const res = await inspectSchema(datasetId, text);
      setInspected(res);
      if (res.format === "openapi") {
        if (res.operations.length === 0) {
          setError("No operations with request or response schemas were found in this OpenAPI document.");
        } else {
          setSelectedOpIdx(0);
          setSelectedBodyId(res.operations[0]?.bodies[0]?.id ?? "");
        }
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setSpecContent(text);
    await handleInspect(text);
  }

  async function handlePreviewSpec() {
    if (!inspected) {
      await handleInspect(specContent);
      return;
    }
    if (inspected.format === "json_schema") {
      await runPreview({ kind: "json_schema", content: specContent });
      return;
    }
    if (!selectedOp) {
      setError("Select an operation.");
      return;
    }
    const body = selectedOp.bodies.find((b) => b.id === selectedBodyId) ?? selectedOp.bodies[0];
    if (!body) {
      setError("Select a request or response body.");
      return;
    }
    await runPreview({
      kind: "openapi",
      content: specContent,
      method: selectedOp.method,
      operation_path: selectedOp.path,
      body_kind: body.kind,
      status_code: body.status_code,
      content_type: body.content_type,
    });
  }

  async function handleApply() {
    if (!lastRequest) return;
    setError(null);
    setBusy(true);
    try {
      const res = await applySchema(datasetId, lastRequest);
      onApplied(res);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const diffRows: Array<{ status: "New" | "Changed" | "Unchanged"; diff: SchemaFieldDiff }> = preview
    ? [
        ...preview.new.map((diff) => ({ status: "New" as const, diff })),
        ...preview.changed.map((diff) => ({ status: "Changed" as const, diff })),
        ...preview.unchanged.map((diff) => ({ status: "Unchanged" as const, diff })),
      ]
    : [];

  return (
    <div className="stack">
      <Tabs
        label="Schema source"
        tabs={[
          {
            name: "Paste sample JSON",
            panel: (
              <div className="stack stack--tight" style={{ marginTop: "var(--space-3)" }}>
                <TextArea
                  label="Sample JSON payload"
                  rows={8}
                  value={sampleJson}
                  onChange={(e) => {
                    setSampleJson(e.target.value);
                    setPreview(null);
                  }}
                  placeholder='{"order": {"id": "ord-1", "items": [{"sku": "ABC", "qty": 2}]}}'
                />
                <div className="actions">
                  <button
                    type="button"
                    className="btn btn--secondary"
                    disabled={busy || !sampleJson.trim()}
                    onClick={() => runPreview({ kind: "sample_json", content: sampleJson })}
                  >
                    {busy ? "Previewing…" : "Preview fields"}
                  </button>
                </div>
              </div>
            ),
          },
          {
            name: "Upload OpenAPI / JSON Schema",
            panel: (
              <div className="stack stack--tight" style={{ marginTop: "var(--space-3)" }}>
                <div className="field">
                  <label htmlFor={fileInputId}>OpenAPI 3.x or JSON Schema file (.json, .yaml, .yml)</label>
                  <input id={fileInputId} type="file" accept=".json,.yaml,.yml" onChange={handleFileChange} />
                </div>
                <TextArea
                  label="Or paste specification"
                  rows={6}
                  value={specContent}
                  onChange={(e) => {
                    setSpecContent(e.target.value);
                    setInspected(null);
                    setPreview(null);
                  }}
                  placeholder="Paste OpenAPI 3.x (JSON or YAML) or JSON Schema..."
                />
                <div className="actions">
                  <button
                    type="button"
                    className="btn btn--secondary"
                    disabled={busy || !specContent.trim()}
                    onClick={() => handleInspect(specContent)}
                  >
                    Inspect specification
                  </button>
                </div>

                {inspected?.format === "openapi" && inspected.operations.length > 0 && (
                  <div className="stack stack--tight">
                    <SelectField
                      label="Operation"
                      value={String(selectedOpIdx)}
                      onChange={(e) => {
                        const idx = Number(e.target.value);
                        setSelectedOpIdx(idx);
                        setSelectedBodyId(inspected.operations[idx]?.bodies[0]?.id ?? "");
                        setPreview(null);
                      }}
                    >
                      {inspected.operations.map((op, i) => (
                        <option key={`${op.method}:${op.path}`} value={String(i)}>
                          {op.method} {op.path}
                          {op.summary ? ` — ${op.summary}` : ""}
                        </option>
                      ))}
                    </SelectField>

                    {selectedOp && (
                      <SelectField
                        label="Request / Response body"
                        value={selectedBodyId}
                        onChange={(e) => {
                          setSelectedBodyId(e.target.value);
                          setPreview(null);
                        }}
                      >
                        {selectedOp.bodies.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.kind === "request" ? "Request body" : `Response ${b.status_code}`} ({b.content_type})
                          </option>
                        ))}
                      </SelectField>
                    )}

                    <div className="actions">
                      <button type="button" className="btn btn--secondary" disabled={busy} onClick={handlePreviewSpec}>
                        {busy ? "Previewing…" : "Preview fields"}
                      </button>
                    </div>
                  </div>
                )}

                {inspected?.format === "json_schema" && (
                  <div className="stack stack--tight">
                    <p className="muted">Detected JSON Schema.</p>
                    <div className="actions">
                      <button type="button" className="btn btn--secondary" disabled={busy} onClick={handlePreviewSpec}>
                        {busy ? "Previewing…" : "Preview fields"}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ),
          },
        ]}
      />

      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}

      {preview && (
        <div className="stack stack--tight">
          {preview.warnings.length > 0 && (
            <div className="alert alert--warn" role="status">
              {preview.warnings.map((w) => (
                <p key={w}>{w}</p>
              ))}
            </div>
          )}

          <p className="muted">
            Preview: <strong>{preview.counts.new} new</strong>, <strong>{preview.counts.changed} changed</strong>,{" "}
            <strong>{preview.counts.unchanged} unchanged</strong>
          </p>

          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Schema import preview</caption>
              <thead>
                <tr>
                  <th scope="col">Status</th>
                  <th scope="col">Path</th>
                  <th scope="col">Type</th>
                  <th scope="col">Nullable</th>
                  <th scope="col">Details</th>
                </tr>
              </thead>
              <tbody>
                {diffRows.map(({ status, diff }) => (
                  <tr key={diff.path}>
                    <td>
                      <span className="tag">{status}</span>
                    </td>
                    <td>
                      <code>{diff.path}</code>
                    </td>
                    <td>
                      <code>{diff.data_type}</code>
                    </td>
                    <td>{diff.nullable ? "Yes" : "No"}</td>
                    <td className="muted">
                      {diff.changes.length > 0 ? diff.changes.join(", ") : (diff.description ?? "")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="dialog__foot">
        <button type="button" className="btn btn--secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        {preview && (
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy || (preview.counts.new === 0 && preview.counts.changed === 0)}
            onClick={handleApply}
          >
            {busy ? "Applying…" : "Apply schema"}
          </button>
        )}
      </div>
    </div>
  );
}
