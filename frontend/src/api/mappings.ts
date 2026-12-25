import { api } from "./client";
import type { QuestionStatus, QuestionTargetType } from "./questions";
import type { AuditActor, AuditInfo, Flow, FlowNode } from "./types";

/** US-401: a field of a hop's source or target dataset. */
export interface HopField {
  id: string;
  parent_field_id: string | null;
  name: string;
  path: string;
  is_array: boolean;
  data_type: string;
  length: number | null;
  precision: number | null;
  scale: number | null;
  missing_in_source?: boolean;
  /** US-2207: the name business people use. */
  business_name?: string | null;
  /** US-2202: the values or codes the field may hold, as free text. */
  allowed_values?: string | null;
  /** US-2201: holds personal or sensitive data. */
  sensitive?: boolean;
}

/** US-404/US-604: a source that may not fit its target or is missing in source. Never blocks a save. */
export interface MappingWarning {
  kind: "type" | "length" | "missing_in_source";
  message: string;
  /** The source it is about; null when it is about all of them (a concat's total length). */
  source_field_id: string | null;
}

export type TransformType = "direct" | "concat" | "lookup" | "constant" | "expression" | "not_needed";

/** US-402: the types in the order the dropdown lists them, with a hint for the rule box. */
export const TRANSFORM_TYPES: { value: TransformType; label: string; placeholder: string }[] = [
  { value: "direct", label: "Direct", placeholder: "Optional rule" },
  { value: "concat", label: "Concat", placeholder: "e.g. first_name + ' ' + last_name" },
  { value: "lookup", label: "Lookup", placeholder: "e.g. ref.country by iso2 → name" },
  { value: "constant", label: "Constant", placeholder: "e.g. 'NEW'" },
  { value: "expression", label: "Expression", placeholder: "e.g. amount * 100" },
  // US-403: the field is deliberately left empty; the rule box holds the reason.
  { value: "not_needed", label: "Not needed", placeholder: "Reason, e.g. set by a DB trigger" },
];

/** Types that take no source field: the grid shows a note instead of the source picker. */
export const NO_SOURCE: ReadonlySet<TransformType> = new Set(["constant", "not_needed"]);

/** US-1701: a reusable rule, as a mapping row names it. */
export interface RuleRef {
  id: string;
  name: string;
  /** US-1702: it is a lookup that reads a sensitive field. */
  sensitive?: boolean;
}

/** What one grid row holds: its sources, type and rule, saved or not. */
export interface RowValue {
  source_field_ids: string[];
  transform_type: TransformType;
  rule: string | null;
  /** US-1701: the reusable rule the row uses; its type and rule can't be edited on the row. */
  reusable_rule: RuleRef | null;
}

/**
 * US-402, the same checks as the API (`mappings.service.rule_problem`), so the grid can hold a
 * half-done row (a concat with no rule yet) instead of sending it to fail. Null when it can be
 * saved; a direct row with no sources is "not mapped", which is fine too.
 */
export function ruleProblem({ source_field_ids, transform_type, rule }: Omit<RowValue, "reusable_rule">): string | null {
  const n = source_field_ids.length;
  if (transform_type === "not_needed") {
    if (n) return "a field marked not needed takes no source fields";
    return rule?.trim() ? null : "a field marked not needed needs a reason";
  }
  if (transform_type === "direct" && n > 1) return `a direct mapping takes one source field, not ${n}: use concat or expression`;
  if (transform_type === "constant" && n) return "a constant mapping takes no source fields";
  if ((transform_type === "concat" || transform_type === "lookup") && !n) return `a ${transform_type} mapping needs at least one source field`;
  if (transform_type !== "direct" && !rule?.trim()) return `${transform_type === "expression" ? "an" : "a"} ${transform_type} mapping needs a rule`;
  return null;
}

export interface Mapping {
  id: string;
  target_field_id: string;
  /** In the order they were picked. */
  source_field_ids: string[];
  transform_type: TransformType;
  rule: string | null;
  reusable_rule: RuleRef | null;
  /** US-405: a free-text note on the row. */
  note: string | null;
  /** US-405/US-2101: derived read-only flag; true when at least one Open question exists. */
  open_question: boolean;
  /** US-2101: number of Open questions on this row. */
  open_question_count?: number;
  /** US-2101: total questions (open + history) on this row. */
  question_count?: number;
  /** False for a row that only holds a note or an open question: its target is still unmapped. */
  mapped: boolean;
  /** US-404: computed by the API on every read and save. */
  warnings: MappingWarning[];
  audit: AuditInfo;
}

/** One hop (node N → node N+1): both datasets' fields and the hop's mappings. */
export interface Hop {
  flow_id: string;
  source_node: FlowNode;
  target_node: FlowNode;
  source_fields: HopField[];
  target_fields: HopField[];
  mappings: Mapping[];
}

/** US-406: an unambiguous exact-name suggestion for an unmapped target leaf. */
export interface MappingSuggestion {
  target_field_id: string;
  target_path: string;
  source_field_id: string;
  source_path: string;
}

export interface MappingRow {
  target_field_id: string;
  /** Empty on a direct row removes its mapping; constant and expression rows may have none. Left out: kept (US-405). */
  source_field_ids?: string[];
  /** Left out: the mapping keeps its type (a new one is direct). */
  transform_type?: TransformType;
  /** Left out: the mapping keeps its rule. Blank or null clears it. */
  rule?: string | null;
  /** US-1701. A reusable rule to use; null detaches the row. Left out: kept. */
  rule_id?: string | null;
  /** US-405. Left out: kept. Blank or null clears it. */
  note?: string | null;
  /** US-405. Left out: kept. An unmapped row stays while it has a note or this flag. */
  open_question?: boolean;
}

/** US-405/US-2101/US-2102: an open question visible in a flow (row, hop, flow, field, or dataset). */
export interface OpenQuestion {
  target_type?: QuestionTargetType;
  mapping_id: string | null;
  source_node_id: string | null;
  target_node_id: string | null;
  /** Position of the hop's target node. */
  target_position: number;
  target_field_id: string | null;
  target_path: string;
  field_id?: string | null;
  dataset_id?: string | null;
  target_label?: string | null;
  note: string | null;
  mapped: boolean;
  updated_at: string;
  question_id?: string | null;
  text?: string | null;
  status?: QuestionStatus | null;
  answer?: string | null;
  asked_by?: AuditActor | null;
  asked_at?: string | null;
  owner_user?: AuditActor | null;
  owner_text?: string | null;
  due_date?: string | null;
  days_open?: number;
  overdue?: boolean;
}

const hopPath = (flowId: string, sourceId: string, targetId: string) => `/flows/${flowId}/hops/${sourceId}/${targetId}`;

export const hopApi = {
  get: (flowId: string, sourceId: string, targetId: string) => api<Hop>(hopPath(flowId, sourceId, targetId)),
  suggestions: (flowId: string, sourceId: string, targetId: string) =>
    api<MappingSuggestion[]>(`${hopPath(flowId, sourceId, targetId)}/suggestions`),
  save: (flowId: string, sourceId: string, targetId: string, rows: MappingRow[]) =>
    api<Hop>(`${hopPath(flowId, sourceId, targetId)}/mappings`, { method: "PUT", body: { rows } }),
  /** US-2203: blank clears a note. */
  saveNotes: (flowId: string, sourceId: string, targetId: string, notes: { filter: string; join: string }) =>
    api<Flow>(`${hopPath(flowId, sourceId, targetId)}/notes`, { method: "PATCH", body: notes }),
  openQuestions: (flowId: string) => api<OpenQuestion[]>(`/flows/${flowId}/open-questions`),
};

/**
 * Turns one pasted cell into source fields. A cell names one field by path (`order.email`),
 * or by name when only one source field has it; several fields are separated by `,` `;` or `+`.
 * Matching ignores case when it is unambiguous.
 */
export function resolveSources(cell: string, fields: HopField[]): { ids: string[]; unknown: string[] } {
  const byExact = new Map(fields.map((f) => [f.path, f]));
  const one = (token: string): HopField | undefined => {
    const exact = byExact.get(token);
    if (exact) return exact;
    const lower = token.toLowerCase();
    const byPath = fields.filter((f) => f.path.toLowerCase() === lower);
    if (byPath.length === 1) return byPath[0];
    const byName = fields.filter((f) => f.name.toLowerCase() === lower);
    return byName.length === 1 ? byName[0] : undefined;
  };
  const whole = one(cell);
  if (whole) return { ids: [whole.id], unknown: [] };
  const ids: string[] = [];
  const unknown: string[] = [];
  for (const token of cell.split(/\s*[,;+]\s*/).filter(Boolean)) {
    const f = one(token);
    if (f) ids.push(f.id);
    else unknown.push(token);
  }
  return { ids: [...new Set(ids)], unknown };
}

/** Splits clipboard text from Excel into the first column's cells, one per line. */
export function pastedCells(text: string): string[] {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  return lines.map((line) => (line.split("\t")[0] ?? "").trim());
}
