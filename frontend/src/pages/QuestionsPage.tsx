import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, errorText } from "../api/client";
import {
  QUESTION_STATUS_LABELS,
  QUESTION_STATUSES,
  QUESTION_TARGET_LABELS,
  isUnresolved,
  questionApi,
  type GlobalQuestion,
  type QuestionStatus,
  type QuestionUpdate,
} from "../api/questions";
import type { AuditActor, FlowSummary, Project, System } from "../api/types";
import { buildDrawerPagination, Dialog, useScrollSelectedIntoView } from "../components/Dialog";
import { OverdueBadge, QuestionStatusTag } from "../components/QuestionBadges";
import { flowUrl, hopUrl, mappingUrl } from "../routes";
import { usePageTitle } from "../components/usePageTitle";

/** Status filter value for every status that still needs an answer. */
const UNRESOLVED_FILTER = "unresolved";

/** How long the Owner box waits after the last keystroke before it filters. */
const OWNER_DEBOUNCE_MS = 300;
/** How long "Question saved." stays on screen. */
const NOTICE_MS = 4000;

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
 * US-2105/BUG-222: central Questions page rendered as a compact scannable table with a
 * right-side detail drawer matching the Field/Dataset page pattern.
 */
export function QuestionsPage() {
  usePageTitle("Questions");
  const [params, setParams] = useSearchParams();
  const [items, setItems] = useState<GlobalQuestion[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [flows, setFlows] = useState<FlowSummary[]>([]);
  const [systems, setSystems] = useState<System[]>([]);
  const [owners, setOwners] = useState<AuditActor[]>([]);

  const projectId = params.get("project_id") ?? "";
  const flowId = params.get("flow_id") ?? "";
  const systemId = params.get("system_id") ?? "";
  const owner = params.get("owner") ?? "";
  // The Owner box types into local state; the URL (and so the API) follows after a pause.
  const [ownerDraft, setOwnerDraft] = useState(owner);
  const ownerTimer = useRef<number | undefined>(undefined);
  // "unresolved" is a group filter (open, in progress, deferred); anything else is one status.
  const status = (params.get("status") ?? "") as QuestionStatus | typeof UNRESOLVED_FILTER | "";

  const selected = items?.find((q) => q.id === selectedId) ?? null;
  const tbodyRef = useScrollSelectedIntoView(selected?.id ?? null);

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

  useEffect(() => () => window.clearTimeout(ownerTimer.current), []);

  function typeOwner(value: string) {
    setOwnerDraft(value);
    window.clearTimeout(ownerTimer.current);
    ownerTimer.current = window.setTimeout(() => setFilter("owner", value.trim()), OWNER_DEBOUNCE_MS);
  }

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(t);
  }, [notice]);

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
        status: status && status !== UNRESOLVED_FILTER ? status : undefined,
        unresolved: status === UNRESOLVED_FILTER || undefined,
      })
      .then(
        (list) => {
          if (!active) return;
          setItems(list.questions);
          setTruncated(list.truncated);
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
  }, [projectId, flowId, systemId, owner, status]);

  async function updateQuestion(id: string, patch: QuestionUpdate) {
    setError(null);
    const saved = await questionApi.update(id, patch);
    // A save can move the question out of the current filters (say, answering one while
    // showing Open only). Keep it in the open drawer until the user moves on.
    setItems((prev) => prev && prev.map((q) => (q.id === id ? { ...q, ...saved } : q)));
    setNotice("Question saved.");
  }

  const hasFilters = Boolean(projectId || flowId || systemId || owner || status);

  return (
    <div className="page page--wide">
      <header className="page__head">
        <h1>
          Questions{" "}
          {items && (
            <span className="page__count">
              ({items.length}
              {truncated ? "+" : ""})
            </span>
          )}
        </h1>
        <p className="page__lede">
          Track, filter, and resolve questions across mapping rows, hops, flows, datasets, and fields.
        </p>
      </header>

      <section aria-label="Filter questions" className="panel">
        <div className="question-filters">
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
              value={ownerDraft}
              onChange={(e) => typeOwner(e.target.value)}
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
              <option value={UNRESOLVED_FILTER}>All unresolved</option>
              {QUESTION_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {QUESTION_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
          {hasFilters && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => {
                window.clearTimeout(ownerTimer.current);
                setOwnerDraft("");
                setParams({}, { replace: true });
              }}>
              Clear filters
            </button>
          )}
        </div>
      </section>

      <div role="status" aria-live="polite">
        {notice && <p className="alert alert--ok">{notice}</p>}
      </div>
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}

      {items === null && !error && <p className="muted">Loading questions…</p>}
      {truncated && (
        <p className="search-page__truncated">
          Showing the first {items?.length} questions, unresolved and overdue first. Narrow the filters to see the rest.
        </p>
      )}
      {items && items.length === 0 && (
        <div className="empty">
          <p>{hasFilters ? "No questions match the current filters." : "No questions recorded yet."}</p>
        </div>
      )}
      {items && items.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Questions across the workspace</caption>
            <thead>
              <tr>
                <th scope="col">Status</th>
                <th scope="col">Target</th>
                <th scope="col">Question</th>
                <th scope="col">Context</th>
                <th scope="col">Owner</th>
                <th scope="col">Age / Due</th>
              </tr>
            </thead>
            <tbody ref={tbodyRef}>
              {items.map((q) => {
                const contextParts = [q.project_name, q.flow_name, q.system_name].filter(Boolean);
                const isSelected = selected?.id === q.id;
                return (
                  <tr
                    key={q.id}
                    className={isSelected ? "is-clickable is-selected" : "is-clickable"}
                    data-status={q.status}
                    onClick={() => setSelectedId(q.id)}
                  >
                    <td>
                      <span className="tag-row">
                        <QuestionStatusTag status={q.status} />
                        {q.overdue && (
                          <OverdueBadge />
                        )}
                      </span>
                    </td>
                    <td>
                      <span className="tag-row">
                        <span className="tag">{QUESTION_TARGET_LABELS[q.target_type]}</span>
                        {/* The row's keyboard way in: the drawer opens from this button. */}
                        <button
                          type="button"
                          className="btn-link table__link"
                          // Starts with the visible text (WCAG 2.5.3), then says which question it opens.
                          aria-label={`${q.target_label ?? QUESTION_TARGET_LABELS[q.target_type]}: ${q.text}`}
                          onClick={() => setSelectedId(q.id)}
                        >
                          <code>{q.target_label ?? QUESTION_TARGET_LABELS[q.target_type]}</code>
                        </button>
                      </span>
                    </td>
                    <td className="cell-truncate" title={q.text}>
                      {q.text}
                    </td>
                    <td className="cell-meta">
                      {contextParts.length > 0 ? contextParts.join(" · ") : "—"}
                    </td>
                    <td>{q.owner_user?.username ?? q.owner_text ?? "Unassigned"}</td>
                    <td className="cell-meta cell-nowrap">
                      {q.days_open}d open
                      {q.due_date ? ` · Due ${q.due_date}` : ""}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Dialog
        open={selected !== null}
        variant="drawer"
        title={selected ? `${QUESTION_TARGET_LABELS[selected.target_type]}: ${selected.target_label ?? "Question"}` : "Question"}
        onClose={() => setSelectedId(null)}
        pagination={buildDrawerPagination(items ?? [], selected, (q) => setSelectedId(q.id))}
        recordKey={selected ? `${selected.id}:${selected.audit.updated_at}` : null}
      >
        {selected && (
          <QuestionDrawerBody
            key={selected.id}
            question={selected}
            owners={owners}
            canWrite={selected.can_edit}
            onSave={async (patch) => {
              await updateQuestion(selected.id, patch);
            }}
          />
        )}
      </Dialog>
    </div>
  );
}

function QuestionDrawerBody({
  question: q,
  owners,
  canWrite,
  onSave,
}: {
  question: GlobalQuestion;
  owners: AuditActor[];
  canWrite: boolean;
  onSave: (patch: QuestionUpdate) => Promise<void>;
}) {
  const [answer, setAnswer] = useState(q.answer ?? "");
  const [ownerUserId, setOwnerUserId] = useState(q.owner_user?.id ?? "");
  const [ownerText, setOwnerText] = useState(q.owner_text ?? "");
  const [dueDate, setDueDate] = useState(q.due_date ?? "");
  const [status, setStatus] = useState<QuestionStatus>(q.status);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const href = targetHref(q);
  const contextParts = [q.project_name, q.flow_name, q.system_name].filter(Boolean);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    try {
      const cleanedAnswer = answer.trim() || null;
      const nextStatus: QuestionStatus =
        isUnresolved(status) && cleanedAnswer && !q.answer ? "answered" : status;
      await onSave({
        answer: cleanedAnswer,
        status: nextStatus,
        owner_user_id: ownerUserId || null,
        owner_text: ownerUserId ? null : ownerText.trim() || null,
        due_date: dueDate || null,
      });
      setStatus(nextStatus);
    } catch (err) {
      setSaveError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="stack">
      <div className="stack stack--tight">
        <div className="tag-row">
          <QuestionStatusTag status={q.status} />
          <span className="tag">{QUESTION_TARGET_LABELS[q.target_type]}</span>
          {q.overdue && (
            <OverdueBadge />
          )}
          <span className="muted">{q.days_open}d open</span>
        </div>
        <p className="question-text">{q.text}</p>
        {contextParts.length > 0 && <p className="question-meta">{contextParts.join(" · ")}</p>}
        <p className="question-meta">
          {q.asked_by ? `Asked by ${q.asked_by.username}` : "Asked"} · {shortDate(q.asked_at)}
        </p>
        {href && (
          <div>
            <Link to={href} className="btn btn--secondary btn--sm">
              Open {QUESTION_TARGET_LABELS[q.target_type].toLowerCase()}
            </Link>
          </div>
        )}
      </div>

      {canWrite ? (
        <form className="stack" onSubmit={(e) => void handleSubmit(e)}>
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
      ) : (
        <dl className="audit">
          <div>
            <dt>Owner</dt>
            <dd>{q.owner_user?.username ?? q.owner_text ?? "Unassigned"}</dd>
          </div>
          <div>
            <dt>Due date</dt>
            <dd>{q.due_date ?? "None"}</dd>
          </div>
          <div>
            <dt>Answer</dt>
            <dd>{q.answer ?? "Not answered yet"}</dd>
          </div>
        </dl>
      )}
    </div>
  );
}
