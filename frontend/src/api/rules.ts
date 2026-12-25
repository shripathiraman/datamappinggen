import { api } from "./client";
import type { TransformType } from "./mappings";
import type { AuditInfo } from "./types";

/** US-1701: a named rule that the mappings of one project share. */
export interface Rule {
  id: string;
  project_id: string;
  name: string;
  transform_type: TransformType;
  rule: string;
  mapping_count: number;
  audit: AuditInfo;
}

/** The types a reusable rule can have. */
export const REUSABLE_TYPES: ReadonlySet<TransformType> = new Set(["concat", "constant", "expression"]);

export const rulesApi = {
  list: (projectId: string) => api<Rule[]>(`/projects/${projectId}/rules`),
  create: (projectId: string, body: Pick<Rule, "name" | "transform_type" | "rule">) => api<Rule>(`/projects/${projectId}/rules`, { method: "POST", body }),
  /** `confirm` is how many mappings the user agreed to change with the rule. */
  update: (id: string, body: Partial<Pick<Rule, "name" | "rule">>, confirm: number | null) =>
    api<Rule>(`/rules/${id}${confirm === null ? "" : `?confirm=${confirm}`}`, { method: "PATCH", body }),
};
