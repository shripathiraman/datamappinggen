import { api } from "./client";
import type { TransformType } from "./mappings";
import type { AuditInfo, DatasetKind } from "./types";

/** US-1702: what a reusable lookup reads. The API writes the rule's text from it. */
export interface LookupSpec {
  reference_dataset_id: string;
  match_key_field_id: string;
  return_field_id: string;
  default_value: string | null;
}

/** US-1701: a named rule that the mappings of one project share. */
export interface Rule {
  id: string;
  project_id: string;
  name: string;
  transform_type: TransformType;
  rule: string;
  lookup: (LookupSpec & { reference_dataset: { id: string; name: string; kind: DatasetKind; system_name: string } }) | null;
  mapping_count: number;
  audit: AuditInfo;
}

/** The types a row's own text can be saved as. A reusable lookup is made in the Rules Library. */
export const REUSABLE_TYPES: ReadonlySet<TransformType> = new Set(["concat", "constant", "expression"]);

/** A rule has a text, or is a lookup. */
export type RuleBody = Pick<Rule, "name"> & { rule?: string; lookup?: LookupSpec };

export const rulesApi = {
  list: (projectId: string) => api<Rule[]>(`/projects/${projectId}/rules`),
  create: (projectId: string, body: RuleBody & Pick<Rule, "transform_type">) => api<Rule>(`/projects/${projectId}/rules`, { method: "POST", body }),
  /** `confirm` is how many mappings the user agreed to change with the rule. */
  update: (id: string, body: Partial<RuleBody>, confirm: number | null) =>
    api<Rule>(`/rules/${id}${confirm === null ? "" : `?confirm=${confirm}`}`, { method: "PATCH", body }),
};
