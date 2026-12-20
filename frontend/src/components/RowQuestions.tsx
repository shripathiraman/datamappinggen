import { CircleHelp } from "lucide-react";
import { useEffect, useState } from "react";
import { errorText } from "../api/client";
import {
  QUESTION_STATUS_LABELS,
  questionApi,
  targetKey,
  type Question,
  type QuestionStatus,
  type QuestionTarget,
} from "../api/questions";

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
 * US-2101: first-class questions on a mapping row. Closing or answering keeps the question
 * and its answer visible as history on the row — it is never deleted by un-ticking.
 */
export function RowQuestions({ mappingId, readOnly, onChanged }: RowProps) {
  if (!mappingId) {
    return (
      <p className="muted" style={{ fontSize: "0.85rem", margin: 0 }}>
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
 * US-2102: reusable questions list for any target (mapping row, hop, flow, catalogue field,
 * or dataset).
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newText, setNewText] = useState("");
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
    return () => {
      active = false;
    };
    // Keyed by targetKey(target) in parent wrapper so target identity changes remount cleanly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function ask() {
    const trimmed = newText.trim();
    if (!trimmed) return;
    setSaving(true);
    setError(null);
    try {
      const created = await questionApi.create(target, trimmed);
      setItems((prev) => [created, ...prev]);
      setNewText("");
      onChanged?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  async function update(question: Question, patch: { status?: QuestionStatus; answer?: string | null }) {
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
      {!readOnly && (
        <div className="row-question-form" style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
          <textarea
            className="note-cell__input"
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
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              disabled={saving || !newText.trim()}
              onClick={() => void ask()}
            >
              <CircleHelp aria-hidden size={14} />
              Ask question
            </button>
          </div>
        </div>
      )}
      {loading && items.length === 0 && <p className="muted">Loading questions…</p>}
      {!loading && items.length === 0 && (
        <p className="muted" style={{ fontSize: "0.85rem", margin: 0 }}>
          No questions recorded yet.
        </p>
      )}
      {items.length > 0 && (
        <ul
          className="open-questions"
          aria-label="Questions on this row"
          style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}
        >
          {items.map((q) => (
            <QuestionItem key={q.id} question={q} readOnly={readOnly} onUpdate={update} />
          ))}
        </ul>
      )}
    </div>
  );
}

function QuestionItem({
  question,
  readOnly,
  onUpdate,
}: {
  question: Question;
  readOnly: boolean;
  onUpdate: (q: Question, patch: { status?: QuestionStatus; answer?: string | null }) => Promise<void>;
}) {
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
    <li
      className="open-questions__item"
      data-status={question.status}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "0.35rem",
        padding: "0.5rem 0.65rem",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius)",
        background: question.status === "open" ? "var(--surface-raised, var(--bg))" : "transparent",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
        <span className={question.status === "open" ? "tag tag--question" : "tag"}>
          {QUESTION_STATUS_LABELS[question.status]}
        </span>
        <span className="muted" style={{ fontSize: "0.78rem" }}>
          {question.asked_by ? `Asked by ${question.asked_by.username}` : "Asked"} · {shortDate(question.asked_at)}
        </span>
      </div>
      <p style={{ margin: 0, fontSize: "0.9rem" }}>{question.text}</p>
      {readOnly ? (
        question.answer ? (
          <p className="muted" style={{ margin: 0, fontSize: "0.85rem" }}>
            <strong>Answer:</strong> {question.answer}
            {question.answered_by ? ` (${question.answered_by.username})` : ""}
          </p>
        ) : null
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem", marginTop: "0.2rem" }}>
          <input
            type="text"
            className="note-cell__input"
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
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.4rem" }}>
            <select
              aria-label={`Status for question: ${question.text}`}
              value={question.status}
              onChange={(e) => void onUpdate(question, { status: e.target.value as QuestionStatus })}
              style={{ fontSize: "0.82rem" }}
            >
              {STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {QUESTION_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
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
