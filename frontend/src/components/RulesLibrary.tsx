import { Plus } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ApiError, errorText } from "../api/client";
import { TRANSFORM_TYPES, type TransformType } from "../api/mappings";
import { REUSABLE_TYPES, rulesApi, type Rule } from "../api/rules";
import type { MappingRef } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { AuditStamp } from "./AuditStamp";
import { DeleteSection, MappingList } from "./Catalogue";
import { Dialog } from "./Dialog";
import { SelectField, TextArea, TextField } from "./Field";

const TYPES = TRANSFORM_TYPES.filter((t) => REUSABLE_TYPES.has(t.value));

/** US-1701: the project's reusable rules. */
export function RulesLibrary({ projectId }: { projectId: string }) {
  const { canWrite } = useAuth();
  const [rules, setRules] = useState<Rule[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** The rule being edited, "new", or null when the drawer is closed. */
  const [editing, setEditing] = useState<Rule | "new" | null>(null);

  const load = useCallback(() => rulesApi.list(projectId).then(setRules, (e) => setError(errorText(e))), [projectId]);
  useEffect(() => void load(), [load]);

  function done(message: string) {
    setEditing(null);
    setNotice(message);
    void load();
  }

  const rule = editing === "new" ? null : editing;
  return (
    <section aria-labelledby="rules-heading" className="stack stack--tight">
      <div className="section-head">
        <h2 id="rules-heading" className="section-title">
          Rules Library
        </h2>
        {canWrite && (
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => setEditing("new")}>
            <Plus aria-hidden size={16} />
            New rule
          </button>
        )}
      </div>
      <div role="status" aria-live="polite">
        {notice && <p className="alert alert--ok">{notice}</p>}
      </div>
      {error && (
        <p className="alert alert--error" role="alert">
          {error}
        </p>
      )}
      {rules.length === 0 ? (
        <p className="muted">No reusable rules yet. A rule saved here can be used by every mapping in this project.</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Reusable rules</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Type</th>
                <th scope="col">Rule</th>
                <th scope="col">Used by</th>
                {canWrite && (
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.id}>
                  <td>{r.name}</td>
                  <td>{TYPES.find((t) => t.value === r.transform_type)?.label}</td>
                  <td className="table__clip" title={r.rule}>
                    <code>{r.rule}</code>
                  </td>
                  <td>
                    {r.mapping_count} {r.mapping_count === 1 ? "mapping" : "mappings"}
                  </td>
                  {canWrite && (
                    <td className="table__action">
                      <button type="button" className="btn btn--secondary btn--sm" aria-label={`Edit ${r.name}`} onClick={() => setEditing(r)}>
                        Edit
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Dialog open={editing !== null} variant="drawer" title={rule ? rule.name : "New rule"} onClose={() => setEditing(null)}>
        {editing && (
          <div className="stack">
            {rule && <AuditStamp audit={rule.audit} />}
            <RuleForm projectId={projectId} rule={rule} onDone={(r) => done(`Saved ${r.name}.`)} />
            {rule && <DeleteSection path={`/rules/${rule.id}`} noun="rule" name={rule.name} onRefused={() => void load()} onDeleted={() => done(`Deleted ${rule.name}.`)} />}
          </div>
        )}
      </Dialog>
    </section>
  );
}

function RuleForm({ projectId, rule, onDone }: { projectId: string; rule: Rule | null; onDone: (r: Rule) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The mappings an edit would change, once the API has listed them; saving again confirms. */
  const [affected, setAffected] = useState<{ count: number; mappings: MappingRef[] } | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = { name: String(f.get("name")), rule: String(f.get("rule")) };
    setBusy(true);
    setError(null);
    try {
      onDone(
        rule
          ? // Only what changed, so a rename can't put back a text that someone else has edited.
            await rulesApi.update(
              rule.id,
              { ...(body.name !== rule.name && { name: body.name }), ...(body.rule !== rule.rule && { rule: body.rule }) },
              affected && affected.count,
            )
          : await rulesApi.create(projectId, { ...body, transform_type: f.get("transform_type") as TransformType }),
      );
    } catch (err) {
      setError(errorText(err));
      const detail = err instanceof ApiError ? (err.body as { detail?: { count?: number; mappings?: MappingRef[] } } | null)?.detail : undefined;
      setAffected(detail?.count && detail.mappings ? { count: detail.count, mappings: detail.mappings } : null);
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      <TextField label="Name" name="name" required maxLength={128} defaultValue={rule?.name} hint="Unique within this project. Not case-sensitive." autoComplete="off" />
      {rule ? (
        <p className="muted">Type: {TYPES.find((t) => t.value === rule.transform_type)?.label}. It can't change after the rule is made.</p>
      ) : (
        <SelectField label="Type" name="transform_type">
          {TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </SelectField>
      )}
      <TextArea label="Rule" name="rule" required maxLength={4000} defaultValue={rule?.rule} />
      {error && (
        <div className={affected ? "alert alert--warn" : "alert alert--error"} role="alert">
          <p>{error}</p>
          {affected && <MappingList label="Mappings this changes" mappings={affected.mappings} total={affected.count} />}
        </div>
      )}
      <div className="actions">
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy ? "Saving…" : affected ? `Save and change ${affected.count} ${affected.count === 1 ? "mapping" : "mappings"}` : "Save rule"}
        </button>
      </div>
    </form>
  );
}
