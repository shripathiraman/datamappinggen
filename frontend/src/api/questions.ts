import { api } from "./client";
import type { AuditActor, AuditInfo } from "./types";

export type QuestionStatus = "open" | "answered" | "closed" | "wont_fix";

export const QUESTION_STATUS_LABELS: Record<QuestionStatus, string> = {
  open: "Open",
  answered: "Answered",
  closed: "Closed",
  wont_fix: "Won't fix",
};

export interface Question {
  id: string;
  mapping_id: string;
  text: string;
  status: QuestionStatus;
  answer: string | null;
  asked_by: AuditActor | null;
  asked_at: string;
  answered_by: AuditActor | null;
  answered_at: string | null;
  audit: AuditInfo;
}

export interface QuestionUpdate {
  text?: string;
  status?: QuestionStatus;
  answer?: string | null;
}

export const questionApi = {
  listForMapping: (mappingId: string) => api<Question[]>(`/mappings/${mappingId}/questions`),
  create: (mappingId: string, text: string) =>
    api<Question>(`/mappings/${mappingId}/questions`, { method: "POST", body: { text } }),
  update: (questionId: string, patch: QuestionUpdate) =>
    api<Question>(`/questions/${questionId}`, { method: "PATCH", body: patch }),
};
