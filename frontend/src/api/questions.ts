import { api } from "./client";
import type { AuditActor, AuditInfo } from "./types";

export type QuestionStatus = "open" | "answered" | "closed" | "wont_fix";
export type QuestionTargetType = "mapping" | "hop" | "flow" | "field" | "dataset";

export const QUESTION_STATUS_LABELS: Record<QuestionStatus, string> = {
  open: "Open",
  answered: "Answered",
  closed: "Closed",
  wont_fix: "Won't fix",
};

export const QUESTION_TARGET_LABELS: Record<QuestionTargetType, string> = {
  mapping: "Row",
  hop: "Hop",
  flow: "Flow",
  field: "Field",
  dataset: "Dataset",
};

export interface Question {
  id: string;
  target_type: QuestionTargetType;
  mapping_id: string | null;
  flow_id: string | null;
  source_node_id: string | null;
  target_node_id: string | null;
  field_id: string | null;
  dataset_id: string | null;
  target_label: string | null;
  text: string;
  status: QuestionStatus;
  answer: string | null;
  asked_by: AuditActor | null;
  asked_at: string;
  answered_by: AuditActor | null;
  answered_at: string | null;
  owner_user: AuditActor | null;
  owner_text: string | null;
  due_date: string | null;
  days_open: number;
  overdue: boolean;
  audit: AuditInfo;
}

export interface QuestionCreate {
  text: string;
  owner_user_id?: string | null;
  owner_text?: string | null;
  due_date?: string | null;
}

export interface QuestionUpdate {
  text?: string;
  status?: QuestionStatus;
  answer?: string | null;
  owner_user_id?: string | null;
  owner_text?: string | null;
  due_date?: string | null;
}

export type QuestionTarget =
  | { type: "mapping"; id: string }
  | { type: "flow"; id: string }
  | { type: "hop"; flowId: string; sourceNodeId: string; targetNodeId: string }
  | { type: "field"; id: string }
  | { type: "dataset"; id: string };

function targetPath(target: QuestionTarget): string {
  switch (target.type) {
    case "mapping":
      return `/mappings/${target.id}/questions`;
    case "flow":
      return `/flows/${target.id}/questions`;
    case "hop":
      return `/flows/${target.flowId}/hops/${target.sourceNodeId}/${target.targetNodeId}/questions`;
    case "field":
      return `/fields/${target.id}/questions`;
    case "dataset":
      return `/datasets/${target.id}/questions`;
  }
}

export function targetKey(target: QuestionTarget): string {
  switch (target.type) {
    case "hop":
      return `hop:${target.flowId}:${target.sourceNodeId}:${target.targetNodeId}`;
    default:
      return `${target.type}:${target.id}`;
  }
}

export const questionApi = {
  list: (target: QuestionTarget) => api<Question[]>(targetPath(target)),
  create: (target: QuestionTarget, body: string | QuestionCreate) =>
    api<Question>(targetPath(target), {
      method: "POST",
      body: typeof body === "string" ? { text: body } : body,
    }),
  listForMapping: (mappingId: string) => api<Question[]>(`/mappings/${mappingId}/questions`),
  owners: () => api<AuditActor[]>("/questions/owners"),
  update: (questionId: string, patch: QuestionUpdate) =>
    api<Question>(`/questions/${questionId}`, { method: "PATCH", body: patch }),
};
