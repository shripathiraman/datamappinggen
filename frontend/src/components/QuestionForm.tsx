import { useState, type FormEvent } from "react";
import { errorText } from "../api/client";
import { QUESTION_STATUS_LABELS, QUESTION_STATUSES, isUnresolved, questionOwner, type Question, type QuestionStatus, type QuestionUpdate } from "../api/questions";
import type { AuditActor } from "../api/types";

/** Edits a question on the Questions page and beside what it is about. Nothing is saved before "Save changes" (BUG-233). */
export function QuestionForm({ question: q, owners, onSave }: { question: Question; owners: AuditActor[]; onSave: (patch: QuestionUpdate) => Promise<void> }) {
  const [answer, setAnswer] = useState(q.answer ?? "");
  const [ownerUserId, setOwnerUserId] = useState(q.owner_user?.id ?? "");
  const [ownerText, setOwnerText] = useState(q.owner_text ?? "");
  const [dueDate, setDueDate] = useState(q.due_date ?? "");
  const [status, setStatus] = useState<QuestionStatus>(q.status);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // The owner stays in the list, also when they can't answer (any more) or the list didn't load.
  const owner = q.owner_user;
  const unable = owner !== null && !q.owner_can_answer;

  // Only what was changed here is sent, so a colleague's change to the rest stays.
  const patch: QuestionUpdate = {};
  if (answer.trim() !== (q.answer ?? "")) patch.answer = answer.trim() || null;
  if (ownerUserId !== (q.owner_user?.id ?? "")) patch.owner_user_id = ownerUserId || null;
  if (ownerText.trim() !== (q.owner_text ?? "")) patch.owner_text = ownerText.trim() || null;
  if (dueDate !== (q.due_date ?? "")) patch.due_date = dueDate || null;
  if (status !== q.status) patch.status = status;
  // A first answer answers the question, unless another status was picked with it.
  else if (patch.answer && !q.answer && isUnresolved(status)) patch.status = "answered";

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(patch);
      setStatus(patch.status ?? status);
    } catch (err) {
      setSaveError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="stack" data-dirty={Object.keys(patch).length > 0} onSubmit={(e) => void handleSubmit(e)}>
      {saveError && (
        <p className="alert alert--error" role="alert">
          {saveError}
        </p>
      )}
      <label className="field">
        <span className="field__label">Answer</span>
        <textarea
          rows={3}
          aria-label={`Answer for question: ${q.text}`}
          placeholder="Record an answer…"
          maxLength={4000}
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
        />
      </label>
      <div className="row-2">
        <label className="field">
          <span className="field__label">Owner</span>
          <select
            aria-label={`Owner for question: ${q.text}`}
            value={ownerUserId}
            onChange={(e) => {
              setOwnerUserId(e.target.value);
              if (e.target.value) setOwnerText("");
            }}
          >
            <option value="">Team / other</option>
            {owner && !owners.some((o) => o.id === owner.id) && (
              <option value={owner.id}>{questionOwner(q)}</option>
            )}
            {owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.username}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field__label">Due date</span>
          <input
            type="date"
            aria-label={`Due date for question: ${q.text}`}
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
          />
        </label>
      </div>
      {unable && ownerUserId === owner.id && (
        <p className="alert alert--warn">
          {owner.username} can't answer this question, because they can't edit its project. Choose someone else, or Team / other.
        </p>
      )}
      {!ownerUserId && (
        <label className="field">
          <span className="field__label">Owner team or person (optional)</span>
          <input
            type="text"
            placeholder="e.g. Data Platform"
            maxLength={200}
            value={ownerText}
            onChange={(e) => setOwnerText(e.target.value)}
          />
        </label>
      )}
      <label className="field">
        <span className="field__label">Status</span>
        <select
          aria-label={`Status for question: ${q.text}`}
          value={status}
          onChange={(e) => setStatus(e.target.value as QuestionStatus)}
        >
          {QUESTION_STATUSES.map((s) => (
            <option key={s} value={s}>
              {QUESTION_STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </label>
      <div className="actions">
        <button type="submit" className="btn btn--primary" disabled={saving}>
          {saving ? "Saving…" : "Save changes"}
        </button>
      </div>
    </form>
  );
}
