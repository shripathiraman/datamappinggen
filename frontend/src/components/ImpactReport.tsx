import { ArrowRight, Download, ExternalLink } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { errorText, isMissing } from "../api/client";
import { fetchImpactReport, impactXlsxUrl, type ImpactKind } from "../api/impact";
import type { ImpactReport as ImpactReportData, UsageSide } from "../api/types";
import { SelectField } from "./Field";
import { datasetFieldUrl, datasetUrl, flowUrl, hopUrl, mappingUrl, projectUrl } from "../routes";

const KIND_LABEL: Record<ImpactKind, string> = {
  field: "Field",
  dataset: "Dataset",
  flow: "Flow",
};

const SIDE_LABEL: Record<UsageSide, string> = { source: "Reads from", target: "Writes to", lookup: "Looks up" };
const toSide = (raw: string | null): UsageSide | "" => (raw && raw in SIDE_LABEL ? (raw as UsageSide) : "");

function formatSubjectTitle(data: ImpactReportData): string {
  if (data.subject_kind === "field") {
    return [data.system_name, data.dataset_name, data.subject_name].filter(Boolean).join(" › ");
  }
  if (data.subject_kind === "dataset") {
    return [data.system_name, data.subject_name].filter(Boolean).join(" › ");
  }
  return data.subject_name;
}

/**
 * US-703: Impact report for a field or dataset, with .xlsx export.
 */
export function ImpactReport({
  kind,
  id,
  showFullPageLink = false,
  showSubjectHeader = false,
  onChangeSelection,
  onLoaded,
  onMissing,
}: {
  kind: ImpactKind;
  id: string;
  showFullPageLink?: boolean;
  showSubjectHeader?: boolean;
  onChangeSelection?: () => void;
  onLoaded?: (data: ImpactReportData) => void;
  onMissing?: () => void;
}) {
  const [state, setState] = useState<{ key: string; data: ImpactReportData | null; error: string | null }>({
    key: "",
    data: null,
    error: null,
  });
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();

  const [sideFilter, setSideFilter] = useState(() => toSide(searchParams.get("side")));
  const [flowFilter, setFlowFilter] = useState(() => searchParams.get("flow") ?? "");
  const [transformFilter, setTransformFilter] = useState(() => searchParams.get("transform") ?? "");
  const [openOnly, setOpenOnly] = useState(() => searchParams.get("open") === "1");

  const searchKey = searchParams.toString();
  const [prevSearchKey, setPrevSearchKey] = useState(searchKey);
  if (searchKey !== prevSearchKey) {
    setPrevSearchKey(searchKey);
    setSideFilter(toSide(searchParams.get("side")));
    setFlowFilter(searchParams.get("flow") ?? "");
    setTransformFilter(searchParams.get("transform") ?? "");
    setOpenOnly(searchParams.get("open") === "1");
  }

  const updateFilter = useCallback(
    (key: "side" | "flow" | "transform" | "open", value: string) => {
      if (key === "side") setSideFilter(toSide(value));
      else if (key === "flow") setFlowFilter(value);
      else if (key === "transform") setTransformFilter(value);
      else setOpenOnly(value === "1");

      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value) next.set(key, value);
          else next.delete(key);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const reqKey = `${kind}:${id}`;

  useEffect(() => {
    let current = true;
    fetchImpactReport(kind, id).then(
      (res) => {
        if (!current) return;
        setState({ key: reqKey, data: res, error: null });
        onLoaded?.(res);
      },
      (err: unknown) => {
        if (!current) return;
        setState({ key: reqKey, data: null, error: errorText(err) });
        if (isMissing(err)) onMissing?.();
      },
    );
    return () => {
      current = false;
    };
  }, [kind, id, reqKey, onLoaded, onMissing]);

  const data = state.key === reqKey ? state.data : null;
  const error = state.key === reqKey ? state.error : null;

  const flowOptions = useMemo(() => {
    if (!data) return [];
    const seen = new Map<string, string>();
    for (const r of data.rows) {
      if (!seen.has(r.flow_id)) seen.set(r.flow_id, `${r.project_name} › ${r.flow_name}`);
    }
    return [...seen.entries()].map(([fid, label]) => ({ id: fid, label }));
  }, [data]);

  const transformOptions = useMemo(() => {
    if (!data) return [];
    return [...new Set(data.rows.map((r) => r.transform_type))].sort();
  }, [data]);

  const filteredRows = useMemo(() => {
    if (!data) return [];
    return data.rows.filter((r) => {
      if (sideFilter && r.side !== sideFilter) return false;
      if (flowFilter && r.flow_id !== flowFilter) return false;
      if (transformFilter && r.transform_type !== transformFilter) return false;
      if (openOnly && !r.open_question) return false;
      return true;
    });
  }, [data, sideFilter, flowFilter, transformFilter, openOnly]);

  const hasFilters = Boolean(sideFilter || flowFilter || transformFilter || openOnly);

  function clearFilters() {
    setSideFilter("");
    setFlowFilter("");
    setTransformFilter("");
    setOpenOnly(false);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("side");
        next.delete("flow");
        next.delete("transform");
        next.delete("open");
        return next;
      },
      { replace: true },
    );
  }

  if (error) {
    return (
      <p className="alert alert--error" role="alert">
        {error}
      </p>
    );
  }
  if (!data) {
    return (
      <div className="cat-skeleton" role="status" aria-label="Loading impact report">
        <div className="cat-skeleton__row" />
        <div className="cat-skeleton__row" />
        <div className="cat-skeleton__row" />
      </div>
    );
  }

  const furtherOn = data.mapping_count - new Set(data.rows.filter((r) => r.step === 1).map((r) => r.mapping_id)).size;

  const fullPageBase =
    kind === "field" ? `/fields/${id}/impact` : kind === "dataset" ? `/datasets/${id}/impact` : `/flows/${id}/impact`;
  const filterQs = new URLSearchParams();
  if (sideFilter) filterQs.set("side", sideFilter);
  if (flowFilter) filterQs.set("flow", flowFilter);
  if (transformFilter) filterQs.set("transform", transformFilter);
  if (openOnly) filterQs.set("open", "1");
  const filterSuffix = filterQs.toString();
  const fullPagePath = filterSuffix ? `${fullPageBase}?${filterSuffix}` : fullPageBase;
  const currentReportUrl = `${location.pathname}${location.search}`;

  const subjectHref =
    data.subject_kind === "dataset"
      ? datasetUrl(id, currentReportUrl)
      : data.subject_kind === "flow"
        ? flowUrl(id, currentReportUrl)
        : data.dataset_id
          ? datasetFieldUrl(data.dataset_id, id, currentReportUrl)
          : null;
  const subjectActionLabel =
    data.subject_kind === "dataset" ? "Open dataset" : data.subject_kind === "flow" ? "Open flow" : "Open field";

  return (
    <div className="stack">
      {showSubjectHeader && (
        <div className="stack stack--tight">
          <div className="impact__subject">
            <span className="badge">{KIND_LABEL[data.subject_kind]}</span>
            <h2 className="impact__subject-name">{formatSubjectTitle(data)}</h2>
            {subjectHref && (
              <Link to={subjectHref} className="btn btn--secondary btn--sm">
                {subjectActionLabel}
              </Link>
            )}
          </div>
          {kind === "flow" && (
            <p className="muted" style={{ margin: 0, fontSize: "var(--step--1)" }}>
              Shows external mappings touching datasets used by this flow (excluding this flow&apos;s own mappings).
            </p>
          )}
        </div>
      )}
      <div className="impact__bar">
        <div>
          <p className="impact__summary">
            <strong className="num">{data.project_count}</strong> {data.project_count === 1 ? "project" : "projects"} ·{" "}
            <strong className="num">{data.flow_count}</strong> {data.flow_count === 1 ? "flow" : "flows"} ·{" "}
            <strong className="num">{data.mapping_count}</strong> {data.mapping_count === 1 ? "mapping" : "mappings"}
            {data.rows.length > data.mapping_count && (
              <span>
                {" "}
                ({data.rows.length} rows — some mappings are listed more than once)
              </span>
            )}
            {furtherOn > 0 && <span>, {furtherOn} of them further down the path</span>}
          </p>
          <p className="impact__summary">Covers only projects you can access.</p>
        </div>
        <div className="impact__actions">
          {onChangeSelection && (
            <button type="button" className="btn btn--secondary btn--sm" onClick={onChangeSelection}>
              Change target
            </button>
          )}
          {showFullPageLink && (
            <Link to={fullPagePath} className="btn btn--secondary btn--sm">
              Open full report <ExternalLink aria-hidden size={14} />
            </Link>
          )}
          <a href={impactXlsxUrl(kind, id)} download className="btn btn--secondary btn--sm">
            <Download aria-hidden size={14} /> Export .xlsx
          </a>
        </div>
      </div>

      {data.truncated && (
        <p className="alert alert--warn" role="status">
          This path is very long. The nearest steps are listed and the rest is left out.
        </p>
      )}

      {data.rows.length === 0 ? (
        <p className="empty">
          {kind === "flow"
            ? "No external mappings reference the datasets in this flow yet."
            : `No mappings reference this ${kind} yet.`}
        </p>
      ) : (
        <div className="stack stack--tight">
          <div className="impact__filters" role="region" aria-label="Filter impact rows">
            <SelectField
              label="Side"
              value={sideFilter}
              onChange={(e) => updateFilter("side", e.target.value)}
            >
              <option value="">All sides</option>
              {Object.entries(SIDE_LABEL).map(([side, label]) => (
                <option key={side} value={side}>
                  {label}
                </option>
              ))}
            </SelectField>
            <SelectField
              label="Project / Flow"
              value={flowFilter}
              onChange={(e) => updateFilter("flow", e.target.value)}
            >
              <option value="">All flows</option>
              {flowOptions.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </SelectField>
            <SelectField
              label="Transform"
              value={transformFilter}
              onChange={(e) => updateFilter("transform", e.target.value)}
            >
              <option value="">All transforms</option>
              {transformOptions.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </SelectField>
            <label className="filter-switch">
              <input
                type="checkbox"
                checked={openOnly}
                onChange={(e) => updateFilter("open", e.target.checked ? "1" : "")}
              />
              Open questions only
            </label>
            {hasFilters && (
              <button type="button" className="btn btn--secondary btn--sm" onClick={clearFilters}>
                Clear filters
              </button>
            )}
          </div>
          {hasFilters && (
            <p className="muted" style={{ margin: 0, fontSize: "var(--step--1)" }}>
              Showing {filteredRows.length} of {data.rows.length} rows
            </p>
          )}
          {filteredRows.length === 0 ? (
            <p className="empty">No impact rows match the selected filters.</p>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <caption className="sr-only">Affected projects, flows, hops, mappings and transform rules</caption>
                <thead>
                  <tr>
                    <th scope="col">Step</th>
                    <th scope="col">Project / Flow</th>
                    <th scope="col">Hop</th>
                    <th scope="col">Field</th>
                    <th scope="col">Mapping</th>
                    <th scope="col">Transform</th>
                    <th scope="col">Notes</th>
                    <th scope="col">
                      <span className="sr-only">Open</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((r) => (
                <tr key={`${r.mapping_id}:${r.field_id}:${r.side}`}>
                  <td>
                    {r.step}
                  </td>
                  <td>
                    <div className="muted">
                      <Link className="impact__subtle-link" to={projectUrl(r.project_id, currentReportUrl)}>
                        {r.project_name}
                      </Link>
                    </div>
                    <Link className="table__link" to={flowUrl(r.flow_id, currentReportUrl)}>
                      {r.flow_name}
                    </Link>
                  </td>
                  <td>
                    <Link className="impact__subtle-link hop-inline" to={hopUrl(r.flow_id, r.target_node.id, currentReportUrl, r.source_node.id)}>
                      {r.source_node.name}
                      <ArrowRight aria-hidden size={14} />
                      {r.target_node.name}
                    </Link>
                  </td>
                  <td>
                    <Link className="impact__subtle-link" to={datasetFieldUrl(r.dataset_id, r.field_id, currentReportUrl)}>
                      <code>{r.field_path}</code>
                    </Link>{" "}
                    <span className={`badge ${r.side === "target" ? "badge--target" : "badge--source"}`}>
                      {SIDE_LABEL[r.side]}
                    </span>
                  </td>
                  <td>
                    <div className="impact__mapping">
                      <code>{r.source_paths.join(", ") || "—"}</code>
                      <ArrowRight aria-hidden size={12} />
                      <code>{r.target_path}</code>
                    </div>
                  </td>
                  <td>
                    <span className="badge">{r.transform_type}</span>
                    {r.rule && <code className="lineage__rule">{r.rule}</code>}
                  </td>
                  <td>
                    {r.open_question || r.note ? (
                      <div className="impact__notes">
                        {r.open_question && <span className="badge badge--warn">Open question</span>}
                        {r.note && <span className="impact__note">{r.note}</span>}
                      </div>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="table__action">
                    <Link
                      className="btn btn--secondary btn--sm"
                      to={mappingUrl(r.flow_id, r.target_node.id, r.mapping_id, currentReportUrl, r.source_node.id)}
                    >
                      Open mapping
                    </Link>
                  </td>
                </tr>
              ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
