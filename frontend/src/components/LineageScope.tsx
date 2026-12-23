import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { api } from "../api/client";
import type { FlowRef } from "../api/types";
import { lineageUrl, withDepth } from "../routes";

export interface ScopeOption {
  url: string;
  label: string;
}

function Group({ label, options }: { label: string; options: ScopeOption[] }) {
  if (options.length === 0) return null;
  return (
    <optgroup label={label}>
      {options.map((o) => (
        <option key={o.url} value={o.url}>
          {o.label}
        </option>
      ))}
    </optgroup>
  );
}

/** US-2307: what the Lineage page shows. Every scope has its own address, so choosing one opens it. */
export function LineageScope({
  current,
  depth,
  datasets,
  fields,
}: {
  current: string;
  depth?: string;
  datasets: ScopeOption[];
  fields: ScopeOption[];
}) {
  const navigate = useNavigate();
  const { state } = useLocation() as { state: { scopePicked?: boolean } | null };
  const [flows, setFlows] = useState<FlowRef[]>([]);

  useEffect(() => {
    let mounted = true;
    // Without the list, the page still shows its lineage and the other scopes.
    api<FlowRef[]>("/lineage/flows").then((res) => mounted && setFlows(res), () => {});
    return () => {
      mounted = false;
    };
  }, []);

  const projects = new Map(flows.map((f) => [f.project_id, f.project_name]));
  return (
    <label className="lin-scope">
      Scope
      {/* The next page draws a new list: it keeps the focus, for whoever walks it with the arrow keys. */}
      <select
        value={current}
        autoFocus={state?.scopePicked}
        onChange={(e) => navigate(withDepth(e.target.value, depth), { state: { ...state, scopePicked: true } })}
      >
        <option value={lineageUrl()}>All flows</option>
        {/* Until the list is here, the box must not claim "All flows". */}
        {flows.length === 0 && current.includes("?") && <option value={current}>Current scope</option>}
        <Group label="Projects" options={[...projects].map(([id, name]) => ({ url: lineageUrl("project", id), label: name }))} />
        <Group label="Flows" options={flows.map((f) => ({ url: lineageUrl("flow", f.id), label: `${f.project_name} › ${f.name}` }))} />
        <Group label="Datasets" options={datasets} />
        <Group label="Columns" options={fields} />
      </select>
    </label>
  );
}
