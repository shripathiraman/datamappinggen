import { Download, Upload } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorText } from "../api/client";
import type { ImportTemplate, TemplateKind } from "../api/imports";
import { useAuth } from "../auth/AuthContext";
import { Dialog } from "../components/Dialog";
import { FieldImport } from "../components/FieldImport";
import { HopMappingImport } from "../components/HopMappingImport";
import { usePageTitle } from "../components/usePageTitle";

/**
 * US-501 / US-1803: download the Excel and CSV templates for fields and mappings, read what each
 * column means, and trigger bulk imports inside centered wide (960px) modals from each template
 * section. Viewers see a clear read-only notice and can still download templates.
 */
export function ImportPage() {
  usePageTitle("Import");
  const { user } = useAuth();
  const canWrite = user?.role === "editor" || user?.role === "admin";
  const [templates, setTemplates] = useState<ImportTemplate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeModal, setActiveModal] = useState<TemplateKind | null>(null);
  const [committing, setCommitting] = useState(false);

  useEffect(() => {
    let current = true;
    api<ImportTemplate[]>("/imports/templates").then(
      (t) => current && setTemplates(t),
      (e) => current && setError(errorText(e)),
    );
    return () => {
      current = false;
    };
  }, []);

  const closeModal = () => {
    if (committing) return;
    setActiveModal(null);
  };

  return (
    <div className="page page--wide">
      <header className="page__head">
        <h1>Import</h1>
        <p className="page__lede">
          Prepare fields and mappings offline in Excel or CSV. Download a template or upload your own file with column mapping directly from each section below.
        </p>
      </header>

      {!canWrite && (
        <p className="alert alert--info" role="status">
          Read-only access: you can download templates and review the column reference. Editors and admins can upload and import changes.
        </p>
      )}

      {!templates && !error && (
        <div className="import-skeleton stack" role="status" aria-label="Loading templates">
          <div className="import-skeleton__bar" />
          <div className="import-skeleton__block" />
          <div className="import-skeleton__block" />
        </div>
      )}
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}

      {templates?.map((t) => (
        <section key={t.kind} className="import-template" aria-labelledby={`template-${t.kind}`}>
          <div className="import-template__head">
            <div>
              <h2 id={`template-${t.kind}`} className="section-title">
                {t.title}
              </h2>
              <p className="muted">{t.summary}</p>
              {t.kind === "mappings" && (
                <p className="muted">
                  Select <strong>Import</strong> here to upload a mappings file for any hop, or use <strong>Import from file</strong> next to the hop&apos;s mappings on the flow page.
                </p>
              )}
            </div>
            <div className="actions">
              <a className="btn btn--secondary" href={t.xlsx_url} download>
                <Download aria-hidden size={18} />
                Excel template<span className="sr-only"> for {t.title.toLowerCase()}</span>
              </a>
              <a className="btn btn--secondary" href={t.csv_url} download>
                <Download aria-hidden size={18} />
                CSV template<span className="sr-only"> for {t.title.toLowerCase()}</span>
              </a>
              {canWrite && (
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => setActiveModal(t.kind)}
                >
                  <Upload aria-hidden size={18} />
                  Import<span className="sr-only"> {t.title.toLowerCase()}</span>
                </button>
              )}
            </div>
          </div>
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Columns of the {t.title.toLowerCase()} template</caption>
              <thead>
                <tr>
                  <th scope="col">Column</th>
                  <th scope="col">Required</th>
                  <th scope="col">What to enter</th>
                  <th scope="col">Example</th>
                </tr>
              </thead>
              <tbody>
                {t.columns.map((c) => (
                  <tr key={c.name}>
                    <th scope="row">
                      <code>{c.name}</code>
                    </th>
                    <td>{c.required ? "Yes" : <span className="muted">No</span>}</td>
                    <td>
                      {c.description}
                      {c.choices.length > 0 && (
                        <span className="import-template__choices">
                          One of: {c.choices.map((v, i) => (
                            <span key={v}>
                              {i > 0 && ", "}
                              <code>{v}</code>
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                    <td>{c.example ? <code>{c.example}</code> : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}

      {canWrite && (
        <>
          <Dialog
            open={activeModal === "fields"}
            wide
            title="Import catalogue fields"
            preventClose={committing}
            onClose={closeModal}
          >
            <FieldImport inModal onCommittingChange={setCommitting} />
          </Dialog>
          <Dialog
            open={activeModal === "mappings"}
            wide
            title="Import mappings"
            preventClose={committing}
            onClose={closeModal}
          >
            <HopMappingImport inModal onCommittingChange={setCommitting} />
          </Dialog>
        </>
      )}
    </div>
  );
}
