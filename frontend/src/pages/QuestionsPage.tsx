import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, errorText } from "../api/client";
import {
  QUESTION_STATUS_LABELS,
  QUESTION_TARGET_LABELS,
  questionApi,
  type GlobalQuestion,
  type QuestionStatus,
  type QuestionUpdate,
} from "../api/questions";
import type { AuditActor, FlowSummary, Project, System } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { flowUrl, hopUrl, mappingUrl } from "../routes";

const STATUS_OPTIONS: QuestionStatus[] = ["open", "answered", "closed", "wont_fix"];

function shortDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
}

function targetHref(q: GlobalQuestion): string | null {
  if (q.target_type === "mapping" && q.flow_id && q.target_node_id && q.mapping_id) {
    return mappingUrl(q.flow_id, q.target_node_id, q.mapping_id, null, q.source_node_id ?? undefined);
  }
  if (q.target_type === "hop" && q.flow_id && q.target_node_id) {
    return hopUrl(q.flow_id, q.target_node_id, null, q.source_node_id ?? undefined);
  }
  if (q.target_type === "flow" && q.flow_id) {
    return flowUrl(q.flow_id);
  }
  if (q.target_type === "field" && q.dataset_id && q.field_id) {
    return `/datasets/${q.dataset_id}?field=${q.field_id}`;
  }
  if (q.target_type === "dataset" && q.dataset_id) {
    return `/datasets/${q.dataset_id}`;
  }
  return null;
}

/**
 * US-2105: central Questions page listing every question across projects, flows, systems,
 * fields and datasets, filterable by project, flow, system, owner and status.
 */
export function QuestionsPage() {
  const { canWrite } = useAuth();
  const [params, setParams] = useSearchParams();
  const [items, setItems] = useState<GlobalQuestion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [flows, setFlows] = useState<FlowSummary[]>([]);
  const [systems, setSystems] = useState<System[]>([]);
  const [owners, setOwners] = useState<AuditActor[]>([]);
  const [reload, setReload] = useState(0);

  const projectId = params.get("project_id") ?? "";
  const flowId = params.get("flow_id") ?? "";
  const systemId = params.get("system_id") ?? "";
  const owner = params.get("owner") ?? "";
  const status = (params.get("status") ?? "") as QuestionStatus | "";

  function setFilter(key: string, value: string) {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        if (key === "project_id") next.delete("flow_id");
        return next;
      },
      { replace: true },
    );
  }

  useEffect(() => {
    let active = true;
    Promise.all([
      api<Project[]>("/projects"),
      api<System[]>("/systems"),
      questionApi.owners(),
    ]).then(
      ([p, s, o]) => {
        if (!active) return;
        setProjects(p);
        setSystems(s);
        setOwners(o);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (!projectId) {
      Promise.resolve().then(() => active && setFlows([]));
      return () => {
        active = false;
      };
    }
    api<FlowSummary[]>(`/projects/${projectId}/flows`).then(
      (list) => active && setFlows(list),
      () => active && setFlows([]),
    );
    return () => {
      active = false;
    };
  }, [projectId]);

  useEffect(() => {
    let active = true;
    questionApi
      .listAll({
        project_id: projectId || undefined,
        flow_id: flowId || undefined,
        system_id: systemId || undefined,
        owner: owner || undefined,
        status: status || undefined,
      })
      .then(
        (rows) => {
          if (!active) return;
          setItems(rows);
          setError(null);
        },
        (e) => {
          if (!active) return;
          setError(errorText(e));
        },
      );
    return () => {
      active = false;
    };
  }, [projectId, flowId, systemId, owner, status, reload]);

  async function updateQuestion(id: string, patch: QuestionUpdate) {
    setError(null);
    try {
      await questionApi.update(id, patch);
      setReload((n) => n + 1);
    } catch (e) {
      setError(errorText(e));
    }
  }

  const hasFilters = Boolean(projectId || flowId || systemId || owner || status);

  return (
    <div className="page page--wide">
      <header className="page__head">
        <h1>
          Questions{" "}
          {items && (
            <span className="muted" style={{ fontSize: "1.1rem", fontWeight: 400 }}>
              ({items.length})
            </span>
          )}
        </h1>
        <p className="page__lede">
          Track, filter, and resolve questions across mapping rows, hops, flows, datasets, and fields.
        </p>
      </header>

      <section aria-label="Filter questions" className="panel" style={{ padding: "0.9rem 1rem" }}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
            gap: "0.65rem",
            alignItems: "end",
          }}
        >
          <label className="field">
            <span className="field__label">Project</span>
            <select value={projectId} onChange={(e) => setFilter("project_id", e.target.value)}>
              <option value="">All projects</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">Flow</span>
            <select
              value={flowId}
              disabled={!projectId}
              onChange={(e) => setFilter("flow_id", e.target.value)}
            >
              <option value="">{projectId ? "All flows" : "Select a project first"}</option>
              {flows.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">System</span>
            <select value={systemId} onChange={(e) => setFilter("system_id", e.target.value)}>
              <option value="">All systems</option>
              {systems.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">Owner</span>
            <input
              type="text"
              list="question-owner-options"
              placeholder="Any owner or 'unassigned'"
              value={owner}
              onChange={(e) => setFilter("owner", e.target.value)}
            />
            <datalist id="question-owner-options">
              <option value="unassigned" />
              {owners.map((o) => (
                <option key={o.id} value={o.username} />
              ))}
            </datalist>
          </label>
          <label className="field">
            <span className="field__label">Status</span>
            <select value={status} onChange={(e) => setFilter("status", e.target.value)}>
              <option value="">All statuses</option>
              {STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {QUESTION_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
          {hasFilters && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setParams({}, { replace: true })}>
              Clear filters
            </button>
          )}
        </div>
      </section>

      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}

      {items === null && !error && <p className="muted">Loading questions…</p>}
      {items && items.length === 0 && (
        <div className="empty">
          <p>{hasFilters ? "No questions match the current filters." : "No questions recorded yet."}</p>
        </div>
      )}
      {items && items.length > 0 && (
        <ul
          className="stack stack--tight"
          aria-label="Questions list"
          style={{ listStyle: "none", padding: 0, margin: 0 }}
        >
          {items.map((q) => (
            <GlobalQuestionCard
              key={q.id}
              question={q}
              owners={owners}
              canWrite={canWrite}
              onUpdate={updateQuestion}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function GlobalQuestionCard({
  question: q,
  owners,
  canWrite,
  onUpdate,
}: {
  question: GlobalQuestion;
  owners: AuditActor[];
  canWrite: boolean;
  onUpdate: (id: string, patch: QuestionUpdate) => Promise<void>;
}) {
  const [answerDraft, setAnswerDraft] = useState(q.answer ?? "");
  const [shownAnswer, setShownAnswer] = useState(q.answer);
  const [saving, setSaving] = useState(false);

  if (shownAnswer !== q.answer) {
    setShownAnswer(q.answer);
    setAnswerDraft(q.answer ?? "");
  }

  const href = targetHref(q);
  const contextParts = [q.project_name, q.flow_name, q.system_name].filter(Boolean);

  async function saveAnswer() {
    setSaving(true);
    try {
      const cleaned = answerDraft.trim() || null;
      const nextStatus: QuestionStatus | undefined =
        cleaned && q.status === "open" ? "answered" : undefined;
      await onUpdate(q.id, { answer: cleaned, ...(nextStatus ? { status: nextStatus } : {}) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <li
      className="panel"
      data-status={q.status}
      style={{ display: "flex", flexDirection: "column", gap: "0.5rem", padding: "0.85rem 1rem" }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
        <span style={{ display: "inline-flex", gap: "0.4rem", alignItems: "center", flexWrap: "wrap" }}>
          <span className={q.status === "open" ? "tag tag--question" : "tag"}>
            {QUESTION_STATUS_LABELS[q.status]}
          </span>
          <span className="tag">{QUESTION_TARGET_LABELS[q.target_type]}</span>
          {q.overdue && (
            <span className="tag" data-overdue="true" style={{ color: "var(--danger, #b42318)", borderColor: "var(--danger, #b42318)" }}>
              Overdue
            </span>
          )}
          <span className="muted" style={{ fontSize: "0.8rem" }}>
            {q.days_open}d open
          </span>
          {href ? (
            <Link to={href} className="table__link">
              <code>{q.target_label ?? QUESTION_TARGET_LABELS[q.target_type]}</code>
            </Link>
          ) : (
            <code>{q.target_label ?? QUESTION_TARGET_LABELS[q.target_type]}</code>
          )}
        </span>
        <span className="muted" style={{ fontSize: "0.8rem" }}>
          {q.asked_by ? `Asked by ${q.asked_by.username}` : "Asked"} · {shortDate(q.asked_at)}
        </span>
      </div>

      {contextParts.length > 0 && (
        <div className="muted" style={{ fontSize: "0.8rem" }}>
          {contextParts.join(" · ")}
        </div>
      )}

      <p style={{ margin: 0 }}>{q.text}</p>

      <div className="muted" style={{ fontSize: "0.82rem", display: "flex", gap: "1rem", flexWrap: "wrap" }}>
        <span>
          <strong>Owner:</strong> {q.owner_user?.username ?? q.owner_text ?? "Unassigned"}
        </span>
        {q.due_date && (
          <span>
            <strong>Due:</strong> {q.due_date}
          </span>
        )}
      </div>

      {canWrite ? (
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center", marginTop: "0.2rem" }}>
          <input
            type="text"
            className="note-cell__input"
            style={{ flex: "1 1 240px" }}
            aria-label={`Answer for question: ${q.text}`}
            placeholder="Record an answer…"
            value={answerDraft}
            onChange={(e) => setAnswerDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void saveAnswer();
              }
            }}
          />
          <select
            aria-label={`Owner for question: ${q.text}`}
            value={q.owner_user?.id ?? ""}
            onChange={(e) =>
              void onUpdate(
                q.id,
                e.target.value ? { owner_user_id: e.target.value } : { owner_user_id: null, owner_text: null },
              )
            }
          >
            <option value="">{q.owner_text ? `Text: ${q.owner_text}` : "Unassigned"}</option>
            {owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.username}
              </option>
            ))}
          </select>
          <select
            aria-label={`Status for question: ${q.text}`}
            value={q.status}
            onChange={(e) => void onUpdate(q.id, { status: e.target.value as QuestionStatus })}
          >
            {STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {QUESTION_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            disabled={saving || answerDraft.trim() === (q.answer ?? "").trim()}
            onClick={() => void saveAnswer()}
          >
            Save answer
          </button>
        </div>
      ) : (
        q.answer && (
          <p className="muted" style={{ margin: 0, fontSize: "0.88rem" }}>
            <strong>Answer:</strong> {q.answer}
            {q.answered_by ? ` (${q.answered_by.username})` : ""}
          </p>
        )
      )}
    </li>
  );
}
