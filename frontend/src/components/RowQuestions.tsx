import { CircleHelp, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { errorText } from "../api/client";
import {
  QUESTION_STATUS_LABELS,
  questionApi,
  targetKey,
  type Question,
  type QuestionStatus,
  type QuestionTarget,
  type QuestionUpdate,
} from "../api/questions";
import type { AuditActor } from "../api/types";

interface RowProps {
  mappingId: string | null;
  readOnly: boolean;
  onChanged: () => void;
}

const STATUS_OPTIONS: QuestionStatus[] = ["open", "answered", "closed", "wont_fix"];

function shortDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
}

/**
 * US-2101/BUG-222: first-class questions on a mapping row. Closing or answering keeps the question
 * and its answer visible as history on the row — it is never deleted by un-ticking.
 */
export function RowQuestions({ mappingId, readOnly, onChanged }: RowProps) {
  if (!mappingId) {
    return (
      <p className="muted">
        Save a mapping or note on this row before asking a question.
      </p>
    );
  }
  return (
    <QuestionsList
      target={{ type: "mapping", id: mappingId }}
      readOnly={readOnly}
      placeholder="Ask a question about this row…"
      onChanged={onChanged}
    />
  );
}

/**
 * US-2102/BUG-222: reusable compact questions list for any target (mapping row, hop, flow,
 * catalogue field, or dataset). Both the Ask form and per-question editors stay collapsed until
 * explicitly opened so panels remain scannable and short.
 */
export function QuestionsList({
  target,
  readOnly,
  placeholder = "Ask a question…",
  onChanged,
}: {
  target: QuestionTarget;
  readOnly: boolean;
  placeholder?: string;
  onChanged?: () => void;
}) {
  return (
    <TargetQuestions
      key={targetKey(target)}
      target={target}
      readOnly={readOnly}
      placeholder={placeholder}
      onChanged={onChanged}
    />
  );
}

function TargetQuestions({
  target,
  readOnly,
  placeholder,
  onChanged,
}: {
  target: QuestionTarget;
  readOnly: boolean;
  placeholder: string;
  onChanged?: () => void;
}) {
  const [items, setItems] = useState<Question[]>([]);
  const [owners, setOwners] = useState<AuditActor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [newText, setNewText] = useState("");
  const [newOwnerUserId, setNewOwnerUserId] = useState("");
  const [newOwnerText, setNewOwnerText] = useState("");
  const [newDueDate, setNewDueDate] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    questionApi.list(target).then(
      (rows) => {
        if (!active) return;
        setItems(rows);
        setError(null);
        setLoading(false);
      },
      (e) => {
        if (!active) return;
        setError(errorText(e));
        setLoading(false);
      },
    );
    if (!readOnly) {
      questionApi.owners().then(
        (list) => active && setOwners(list),
        () => {},
      );
    }
    return () => {
      active = false;
    };
    // Keyed by targetKey(target) in parent wrapper so target identity changes remount cleanly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function resetAskForm() {
    setNewText("");
    setNewOwnerUserId("");
    setNewOwnerText("");
    setNewDueDate("");
    setAsking(false);
  }

  async function ask() {
    const trimmed = newText.trim();
    if (!trimmed) return;
    setSaving(true);
    setError(null);
    try {
      const created = await questionApi.create(target, {
        text: trimmed,
        owner_user_id: newOwnerUserId || null,
        owner_text: newOwnerUserId ? null : newOwnerText.trim() || null,
        due_date: newDueDate || null,
      });
      setItems((prev) => [created, ...prev]);
      resetAskForm();
      onChanged?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  async function update(question: Question, patch: QuestionUpdate) {
    setError(null);
    try {
      const updated = await questionApi.update(question.id, patch);
      setItems((prev) => prev.map((q) => (q.id === updated.id ? updated : q)));
      onChanged?.();
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <div className="stack stack--tight">
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      {!readOnly && !asking && (
        <div className="actions">
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => setAsking(true)}>
            <Plus aria-hidden size={14} />
            Ask question
          </button>
        </div>
      )}
      {!readOnly && asking && (
        <div className="panel stack stack--tight" style={{ padding: "0.75rem" }}>
          <label className="field">
            <span className="field__label">Question</span>
            <textarea
              rows={2}
              aria-label="Ask a question"
              placeholder={placeholder}
              maxLength={4000}
              value={newText}
              onChange={(e) => setNewText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void ask();
                }
              }}
            />
          </label>
          <div className="row-2">
            <label className="field">
              <span className="field__label">Owner</span>
              <select
                aria-label="Question owner user"
                value={newOwnerUserId}
                onChange={(e) => {
                  setNewOwnerUserId(e.target.value);
                  if (e.target.value) setNewOwnerText("");
                }}
              >
                <option value="">Team / other</option>
                {owners.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.username}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field__label">Due date</span>
              <input
                type="date"
                aria-label="Due date"
                value={newDueDate}
                onChange={(e) => setNewDueDate(e.target.value)}
              />
            </label>
          </div>
          {!newOwnerUserId && (
            <label className="field">
              <span className="field__label">Owner team or person (optional)</span>
              <input
                type="text"
                aria-label="Owner name or team"
                placeholder="e.g. Data Platform"
                maxLength={200}
                value={newOwnerText}
                onChange={(e) => setNewOwnerText(e.target.value)}
              />
            </label>
          )}
          <div className="actions">
            <button type="button" className="btn btn--ghost btn--sm" onClick={resetAskForm}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={saving || !newText.trim()}
              onClick={() => void ask()}
            >
              <CircleHelp aria-hidden size={14} />
              {saving ? "Saving…" : "Ask question"}
            </button>
          </div>
        </div>
      )}
      {loading && items.length === 0 && <p className="muted">Loading questions…</p>}
      {!loading && items.length === 0 && !asking && (
        <p className="muted">No questions recorded yet.</p>
      )}
      {items.length > 0 && (
        <ul className="open-questions" aria-label="Questions on this row">
          {items.map((q) => (
            <QuestionItem key={q.id} question={q} owners={owners} readOnly={readOnly} onUpdate={update} />
          ))}
        </ul>
      )}
    </div>
  );
}

function QuestionItem({
  question,
  owners,
  readOnly,
  onUpdate,
}: {
  question: Question;
  owners: AuditActor[];
  readOnly: boolean;
  onUpdate: (q: Question, patch: QuestionUpdate) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [answerDraft, setAnswerDraft] = useState(question.answer ?? "");
  const [shownAnswer, setShownAnswer] = useState(question.answer);
  const [saving, setSaving] = useState(false);

  if (shownAnswer !== question.answer) {
    setShownAnswer(question.answer);
    setAnswerDraft(question.answer ?? "");
  }

  const saveAnswer = async () => {
    setSaving(true);
    try {
      const cleaned = answerDraft.trim() || null;
      const nextStatus: QuestionStatus | undefined =
        cleaned && question.status === "open" ? "answered" : undefined;
      await onUpdate(question, { answer: cleaned, ...(nextStatus ? { status: nextStatus } : {}) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <li className="open-questions__item stack stack--tight" data-status={question.status}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
        <span style={{ display: "inline-flex", gap: "0.35rem", alignItems: "center", flexWrap: "wrap" }}>
          <span className={question.status === "open" ? "tag tag--question" : "tag"}>
            {QUESTION_STATUS_LABELS[question.status]}
          </span>
          {question.overdue && (
            <span className="tag" data-overdue="true" style={{ color: "var(--danger, #b42318)", borderColor: "var(--danger, #b42318)" }}>
              Overdue
            </span>
          )}
          <span className="muted" style={{ fontSize: "0.78rem" }}>
            {question.days_open}d open
          </span>
        </span>
        {!readOnly && (
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => setEditing((v) => !v)}
          >
            {editing ? "Done" : "Answer / Edit"}
          </button>
        )}
      </div>

      <p style={{ margin: 0 }}>{question.text}</p>

      <div className="muted" style={{ fontSize: "0.78rem", display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
        <span>
          <strong>Owner:</strong> {question.owner_user?.username ?? question.owner_text ?? "Unassigned"}
        </span>
        {question.due_date && (
          <span>
            <strong>Due:</strong> {question.due_date}
          </span>
        )}
        <span>
          {question.asked_by ? `Asked by ${question.asked_by.username}` : "Asked"} · {shortDate(question.asked_at)}
        </span>
      </div>

      {!editing && question.answer && (
        <p className="muted" style={{ margin: 0, fontSize: "0.85rem" }}>
          <strong>Answer:</strong> {question.answer}
          {question.answered_by ? ` (${question.answered_by.username})` : ""}
        </p>
      )}

      {!readOnly && editing && (
        <div className="stack stack--tight">
          <label className="field">
            <span className="field__label">Answer</span>
            <input
              type="text"
              aria-label={`Answer for question: ${question.text}`}
              placeholder="Record an answer…"
              maxLength={4000}
              value={answerDraft}
              onChange={(e) => setAnswerDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void saveAnswer();
                }
              }}
            />
          </label>
          <div className="row-2">
            <label className="field">
              <span className="field__label">Owner</span>
              <select
                aria-label={`Owner for question: ${question.text}`}
                value={question.owner_user?.id ?? ""}
                onChange={(e) =>
                  void onUpdate(
                    question,
                    e.target.value ? { owner_user_id: e.target.value } : { owner_user_id: null, owner_text: null },
                  )
                }
              >
                <option value="">{question.owner_text ? `Text: ${question.owner_text}` : "Unassigned"}</option>
                {owners.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.username}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field__label">Due date</span>
              <input
                type="date"
                aria-label={`Due date for question: ${question.text}`}
                value={question.due_date ?? ""}
                onChange={(e) => void onUpdate(question, { due_date: e.target.value || null })}
              />
            </label>
          </div>
          <label className="field">
            <span className="field__label">Status</span>
            <select
              aria-label={`Status for question: ${question.text}`}
              value={question.status}
              onChange={(e) => void onUpdate(question, { status: e.target.value as QuestionStatus })}
            >
              {STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {QUESTION_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
          <div className="actions">
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={saving || answerDraft.trim() === (question.answer ?? "").trim()}
              onClick={() => void saveAnswer()}
            >
              Save answer
            </button>
          </div>
          {question.answered_by && question.answered_at && (
            <span className="muted" style={{ fontSize: "0.75rem" }}>
              Answered by {question.answered_by.username} · {shortDate(question.answered_at)}
            </span>
          )}
        </div>
      )}
    </li>
  );
}
