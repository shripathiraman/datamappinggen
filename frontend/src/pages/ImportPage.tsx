import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorText } from "../api/client";
import type { ImportTemplate } from "../api/imports";
import { CanWrite } from "../auth/guards";
import { FieldImport } from "../components/FieldImport";
import { HopMappingImport } from "../components/HopMappingImport";

/**
 * US-501: download the Excel and CSV templates for fields and mappings, and read what each
 * column means. The Excel file carries the same guide on its README sheet; CSV has no sheets,
 * so this page is where CSV users find it. US-502: editors upload a fields file here; a mappings
 * file is imported here after picking its hop, or on the flow page (US-503).
 */
export function ImportPage() {
  const [templates, setTemplates] = useState<ImportTemplate[] | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  return (
    <div className="page page--wide">
      <header className="page__head">
        <h1>Import</h1>
        <p className="page__lede">
          Prepare fields and mappings offline in Excel or CSV. Download a template, keep its header row, and replace the example row with your own.
        </p>
      </header>

      <CanWrite>
        <FieldImport />
        <HopMappingImport />
      </CanWrite>

      {!templates && !error && (
        <p className="muted" role="status">
          Loading templates…
        </p>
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
                  Upload a filled-in file under Import mappings above, or on the flow page with <strong>Import from file</strong> next to the hop's mappings.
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
                    <td>{c.example ? <code>{c.example}</code> : <span className="muted">None</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </div>
  );
}
