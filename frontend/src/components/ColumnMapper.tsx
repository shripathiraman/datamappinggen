import { useEffect, useId, useMemo, useState } from "react";
import { api, errorText } from "../api/client";
import { inspectImportUrl, type ImportInspectResult, type ImportMappingOptions, type TemplateKind } from "../api/imports";

export interface ColumnMapperState {
  options: ImportMappingOptions;
  missingRequired: string[];
  isReady: boolean;
  /** True when the file headers already match standard template columns without custom mapping. */
  isStandard: boolean;
}

interface Props {
  kind: TemplateKind;
  file: File;
  onChange: (state: ColumnMapperState) => void;
}

const MATCH_LABEL: Record<"exact" | "normalized" | "synonym", string> = {
  exact: "Exact match",
  normalized: "Normalized match",
  synonym: "Synonym match",
};

/**
 * US-1801: Inspects an uploaded Excel/CSV file before preview, lets the user pick worksheet
 * and header row, auto-matches recognized headers, shows 3 sample rows, and blocks Preview until
 * every required target column is mapped.
 */
export function ColumnMapper({ kind, file, onChange }: Props) {
  const sheetId = useId();
  const headerRowId = useId();
  const [sheet, setSheet] = useState<string | null>(null);
  const [headerRow, setHeaderRow] = useState<number>(1);
  const requestKey = `${kind}:${file.name}:${file.size}:${file.lastModified}:${sheet ?? ""}:${headerRow}`;
  const [loaded, setLoaded] = useState<{ key: string; inspect: ImportInspectResult | null; error: string | null } | null>(null);
  const [columnMap, setColumnMap] = useState<Record<string, string>>({});

  useEffect(() => {
    let active = true;
    api<ImportInspectResult>(inspectImportUrl(kind, sheet, headerRow), {
      method: "POST",
      file,
    }).then(
      (res) => {
        if (!active) return;
        setLoaded({ key: requestKey, inspect: res, error: null });
        const initial: Record<string, string> = {};
        for (const col of res.columns) {
          initial[String(col.index)] = col.suggested_target ?? "";
        }
        setColumnMap(initial);
      },
      (err) => {
        if (!active) return;
        setLoaded({ key: requestKey, inspect: null, error: errorText(err) });
      },
    );
    return () => {
      active = false;
    };
  }, [kind, file, sheet, headerRow, requestKey]);

  const loading = loaded?.key !== requestKey;
  const inspect = loaded?.key === requestKey ? loaded.inspect : null;
  const error = loaded?.key === requestKey ? loaded.error : null;

  const missingRequired = useMemo(() => {
    if (!inspect) return [];
    const mapped = new Set(Object.values(columnMap).filter(Boolean));
    return inspect.target_columns.filter((c) => c.required && !mapped.has(c.name)).map((c) => c.name);
  }, [inspect, columnMap]);

  const isStandard = useMemo(() => {
    if (!inspect || inspect.header_row !== 1) return false;
    return inspect.columns.every((c) => c.match_kind === "exact" || c.match_kind === "normalized");
  }, [inspect]);

  const duplicateTargets = useMemo(() => {
    const counts = new Map<string, number>();
    for (const v of Object.values(columnMap)) {
      if (!v) continue;
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    return [...counts.entries()].filter(([, n]) => n > 1).map(([name]) => name);
  }, [columnMap]);

  useEffect(() => {
    if (!inspect) {
      onChange({ options: {}, missingRequired: [], isReady: false, isStandard: false });
      return;
    }
    onChange({
      options: {
        sheet: inspect.format === "xlsx" ? inspect.sheet : undefined,
        headerRow: inspect.header_row,
        columnMap,
      },
      missingRequired,
      isReady: !loading && !error && missingRequired.length === 0 && duplicateTargets.length === 0,
      isStandard,
    });
  }, [inspect, columnMap, missingRequired, duplicateTargets, loading, error, isStandard, onChange]);

  const targetOptions = inspect?.target_columns ?? [];

  return (
    <div className="column-mapper stack stack--tight" aria-label="Column mapping">
      <div className="column-mapper__controls">
        {inspect && inspect.sheets.length > 1 && (
          <div className="field">
            <label htmlFor={sheetId}>Worksheet</label>
            <select
              id={sheetId}
              data-no-dirty=""
              value={inspect.sheet}
              onChange={(e) => setSheet(e.target.value)}
            >
              {inspect.sheets.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="field column-mapper__header-row">
          <label htmlFor={headerRowId}>Header row</label>
          <input
            id={headerRowId}
            data-no-dirty=""
            type="number"
            min={1}
            step={1}
            value={headerRow}
            onChange={(e) => {
              const next = Number.parseInt(e.target.value, 10);
              if (Number.isFinite(next) && next >= 1) setHeaderRow(next);
            }}
          />
        </div>
      </div>

      {loading && (
        <p className="muted" role="status">
          Inspecting file columns…
        </p>
      )}

      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}

      {inspect && !loading && (
        <>
          {missingRequired.length > 0 && (
            <p className="alert alert--warn" role="alert">
              Map required {missingRequired.length === 1 ? "field" : "fields"} before previewing:{" "}
              {missingRequired.map((name, i) => (
                <span key={name}>
                  {i > 0 && ", "}
                  <code>{name}</code>
                </span>
              ))}
              .
            </p>
          )}
          {duplicateTargets.length > 0 && (
            <p className="alert alert--error" role="alert">
              Each target field can only be mapped once:{" "}
              {duplicateTargets.map((name, i) => (
                <span key={name}>
                  {i > 0 && ", "}
                  <code>{name}</code>
                </span>
              ))}
              .
            </p>
          )}
          <div className="table-wrap">
            <table className="table column-mapper__table">
              <caption className="sr-only">Map incoming spreadsheet columns to DataMappingGen fields</caption>
              <thead>
                <tr>
                  <th scope="col">Incoming column</th>
                  <th scope="col">Match</th>
                  <th scope="col">Map to field</th>
                  <th scope="col">Sample values</th>
                </tr>
              </thead>
              <tbody>
                {inspect.columns.map((col) => {
                  const key = String(col.index);
                  const selected = columnMap[key] ?? "";
                  return (
                    <tr key={col.index}>
                      <th scope="row">
                        <code>{col.header}</code>
                      </th>
                      <td>
                        {col.match_kind ? (
                          <span className="import-status import-status--new">{MATCH_LABEL[col.match_kind]}</span>
                        ) : (
                          <span className="muted">Unmapped</span>
                        )}
                      </td>
                      <td>
                        <select
                          aria-label={`Map column ${col.header}`}
                          data-no-dirty=""
                          value={selected}
                          onChange={(e) => {
                            const val = e.target.value;
                            setColumnMap((prev) => ({ ...prev, [key]: val }));
                          }}
                        >
                          <option value="">Ignore</option>
                          {targetOptions.map((opt) => (
                            <option key={opt.name} value={opt.name}>
                              {opt.name}
                              {opt.required ? " (required)" : ""}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="column-mapper__samples">
                        {col.samples.filter(Boolean).length > 0 ? (
                          col.samples.map((s, idx) => (
                            <span key={idx} className="column-mapper__sample">
                              {s || <span className="muted">—</span>}
                            </span>
                          ))
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
