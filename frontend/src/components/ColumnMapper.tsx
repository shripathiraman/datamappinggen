import { useEffect, useId, useMemo, useState } from "react";
import { api, errorText } from "../api/client";
import {
  importProfilesUrl,
  inspectImportUrl,
  promoteImportProfileUrl,
  type ImportInspectResult,
  type ImportMappingOptions,
  type ImportProfile,
  type ImportProfileCreate,
  type TemplateKind,
} from "../api/imports";
import { useAuth } from "../auth/AuthContext";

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
  projectId?: string | null;
  importOptions?: Record<string, unknown>;
  onChange: (state: ColumnMapperState) => void;
}

const MATCH_LABEL: Record<"exact" | "normalized" | "synonym" | "profile", string> = {
  exact: "Exact match",
  normalized: "Normalized match",
  synonym: "Synonym match",
  profile: "Profile match",
};

/**
 * US-1801/US-1802: Inspects an uploaded Excel/CSV file before preview, lets the user pick
 * worksheet, header row, and reusable Import Profile, auto-matches recognized headers, shows 3
 * sample rows, and blocks Preview until every required target column is mapped.
 */
export function ColumnMapper({ kind, file, projectId = null, importOptions, onChange }: Props) {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const profileSelectId = useId();
  const profileNameId = useId();
  const sheetId = useId();
  const headerRowId = useId();

  const [profiles, setProfiles] = useState<ImportProfile[]>([]);
  const [profileReload, setProfileReload] = useState(0);
  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  const [savingOpen, setSavingOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [sheet, setSheet] = useState<string | null>(null);
  const [headerRow, setHeaderRow] = useState<number>(1);
  const requestKey = `${kind}:${file.name}:${file.size}:${file.lastModified}:${sheet ?? ""}:${headerRow}:${selectedProfileId}`;
  const [loaded, setLoaded] = useState<{ key: string; inspect: ImportInspectResult | null; error: string | null } | null>(null);
  const [columnMap, setColumnMap] = useState<Record<string, string>>({});

  useEffect(() => {
    let active = true;
    api<ImportProfile[]>(importProfilesUrl(kind, projectId)).then(
      (list) => {
        if (!active) return;
        setProfiles(list);
      },
      () => {
        if (!active) return;
        setProfiles([]);
      },
    );
    return () => {
      active = false;
    };
  }, [kind, projectId, profileReload]);

  useEffect(() => {
    let active = true;
    api<ImportInspectResult>(inspectImportUrl(kind, sheet, headerRow, selectedProfileId || null), {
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
  }, [kind, file, sheet, headerRow, selectedProfileId, requestKey]);

  const loading = loaded?.key !== requestKey;
  const inspect = loaded?.key === requestKey ? loaded.inspect : null;
  const error = loaded?.key === requestKey ? loaded.error : null;

  const selectedProfile = useMemo(
    () => profiles.find((p) => p.id === selectedProfileId) ?? null,
    [profiles, selectedProfileId],
  );

  const missingRequired = useMemo(() => {
    if (!inspect) return [];
    const mapped = new Set(Object.values(columnMap).filter(Boolean));
    return inspect.target_columns.filter((c) => c.required && !mapped.has(c.name)).map((c) => c.name);
  }, [inspect, columnMap]);

  const isStandard = useMemo(() => {
    if (!inspect || inspect.header_row !== 1 || selectedProfileId) return false;
    return inspect.columns.every((c) => c.match_kind === "exact" || c.match_kind === "normalized");
  }, [inspect, selectedProfileId]);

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

  async function saveProfile() {
    if (!inspect || !projectId || !newProfileName.trim()) return;
    setProfileBusy(true);
    setProfileError(null);
    setProfileNotice(null);
    const normalizedMap: Record<string, string> = {};
    for (const col of inspect.columns) {
      normalizedMap[col.normalized] = columnMap[String(col.index)] ?? "";
    }
    const payload: ImportProfileCreate = {
      name: newProfileName.trim(),
      import_kind: kind,
      project_id: projectId,
      sheet_selector: inspect.format === "xlsx" ? inspect.sheet : null,
      header_row: inspect.header_row,
      column_map: normalizedMap,
      defaults: {},
      options: importOptions ?? {},
    };
    try {
      const created = await api<ImportProfile>("/imports/profiles", {
        method: "POST",
        body: payload,
      });
      setSavingOpen(false);
      setNewProfileName("");
      setProfileReload((n) => n + 1);
      setSelectedProfileId(created.id);
      setProfileNotice(`Saved import profile "${created.name}".`);
    } catch (e) {
      setProfileError(errorText(e));
    } finally {
      setProfileBusy(false);
    }
  }

  async function promoteSelected() {
    if (!selectedProfile || selectedProfile.scope !== "project") return;
    setProfileBusy(true);
    setProfileError(null);
    setProfileNotice(null);
    try {
      const promoted = await api<ImportProfile>(promoteImportProfileUrl(selectedProfile.id), {
        method: "POST",
      });
      setProfileReload((n) => n + 1);
      setProfileNotice(`Promoted "${promoted.name}" to Global.`);
    } catch (e) {
      setProfileError(errorText(e));
    } finally {
      setProfileBusy(false);
    }
  }

  const targetOptions = inspect?.target_columns ?? [];
  const globalProfiles = profiles.filter((p) => p.scope === "global");
  const projectProfiles = profiles.filter((p) => p.scope === "project");
  const unmatchedCount = inspect && selectedProfileId ? (inspect.unmatched_headers?.length ?? 0) : 0;

  return (
    <div className="column-mapper stack stack--tight" aria-label="Column mapping">
      <div className="column-mapper__profiles">
        <div className="field">
          <label htmlFor={profileSelectId}>Import profile</label>
          <select
            id={profileSelectId}
            data-no-dirty=""
            value={selectedProfileId}
            onChange={(e) => {
              const id = e.target.value;
              setSelectedProfileId(id);
              setProfileNotice(null);
              setProfileError(null);
              const prof = profiles.find((p) => p.id === id);
              if (prof) {
                setSheet(prof.sheet_selector ?? null);
                setHeaderRow(prof.header_row);
              }
            }}
          >
            <option value="">None (auto-match)</option>
            {globalProfiles.length > 0 && (
              <optgroup label="Global profiles">
                {globalProfiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            )}
            {projectProfiles.length > 0 && (
              <optgroup label="Project profiles">
                {projectProfiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>
        {projectId && inspect && (
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            disabled={profileBusy}
            onClick={() => {
              setSavingOpen((open) => !open);
              setProfileError(null);
            }}
          >
            Save as Import Profile
          </button>
        )}
        {isAdmin && selectedProfile && selectedProfile.scope === "project" && (
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            disabled={profileBusy}
            onClick={() => void promoteSelected()}
          >
            Promote to Global
          </button>
        )}
      </div>

      {savingOpen && projectId && (
        <div className="column-mapper__save-row">
          <div className="field">
            <label htmlFor={profileNameId}>Profile name</label>
            <input
              id={profileNameId}
              data-no-dirty=""
              type="text"
              maxLength={128}
              value={newProfileName}
              placeholder="e.g. Vendor CRM extract"
              onChange={(e) => setNewProfileName(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={profileBusy || !newProfileName.trim()}
            onClick={() => void saveProfile()}
          >
            Save profile
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => {
              setSavingOpen(false);
              setNewProfileName("");
            }}
          >
            Cancel
          </button>
        </div>
      )}

      {profileNotice && (
        <p className="alert alert--ok" role="status">
          {profileNotice}
        </p>
      )}
      {profileError && (
        <p className="alert alert--error" role="alert">
          {profileError}
        </p>
      )}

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
          {unmatchedCount > 0 && (
            <p className="alert alert--warn" role="status">
              New or changed {unmatchedCount === 1 ? "column" : "columns"} not in profile:{" "}
              {inspect.unmatched_headers?.map((name, i) => (
                <span key={name}>
                  {i > 0 && ", "}
                  <code>{name}</code>
                </span>
              ))}
              . Map or ignore {unmatchedCount === 1 ? "it" : "them"} below.
            </p>
          )}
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
