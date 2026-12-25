import { useId, useState } from "react";
import { errorText } from "../api/client";
import { TRANSFORM_TYPES, type RowValue } from "../api/mappings";
import { REUSABLE_TYPES, rulesApi, type Rule } from "../api/rules";

const typeName = (type: Rule["transform_type"]) => TRANSFORM_TYPES.find((t) => t.value === type)?.label;

/** US-1701: the rule of a row that uses a reusable one. Read-only until the row is detached. */
export function LinkedRule({ path, value, readOnly, pending, onDetach, onUndo }: {
  path: string;
  value: RowValue;
  readOnly: boolean;
  /** Why the row isn't saved yet, or null. */
  pending: string | null;
  onDetach: () => void;
  onUndo: () => void;
}) {
  const hintId = useId();
  return (
    <div className="transform-cell" role="group" aria-label={`Reusable rule of ${path}`}>
      <span>
        <span className="tag">{typeName(value.transform_type)}</span> <strong>{value.reusable_rule?.name}</strong>
      </span>
      <code className="transform-cell__rule">{value.rule}</code>
      {!readOnly && (
        <>
          <span id={hintId} className="transform-cell__hint">
            Shared by the project. Detach it to change the text on this row only.
          </span>
          <span className="actions actions--start">
            <button type="button" className="btn btn--secondary btn--sm" aria-describedby={hintId} onClick={onDetach}>
              Detach
            </button>
          </span>
        </>
      )}
      {pending && (
        <span className="transform-cell__hint">
          Not saved: {pending}.{" "}
          <button type="button" className="btn btn--ghost btn--sm" onClick={onUndo}>
            Undo
          </button>
        </span>
      )}
    </div>
  );
}

/** US-1701: pick a saved rule for the row, or save the row's own rule for the whole project. */
export function RuleTools({ path, projectId, value, pending, rules, onPick, onCreated }: {
  path: string;
  projectId: string;
  value: RowValue;
  pending: boolean;
  rules: Rule[];
  onPick: (r: Rule) => void;
  onCreated: (r: Rule) => void;
}) {
  const [picked, setPicked] = useState("");
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canSave = REUSABLE_TYPES.has(value.transform_type) && value.rule !== null && !pending;

  async function create() {
    setBusy(true);
    setError(null);
    try {
      onCreated(await rulesApi.create(projectId, { name, transform_type: value.transform_type, rule: value.rule ?? "" }));
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <div className="transform-cell">
      {rules.length > 0 && (
        // A button applies the choice: arrow keys change a closed select on some systems.
        <span className="rule-picker">
          <select aria-label={`Reusable rule for ${path}`} value={picked} onChange={(e) => setPicked(e.target.value)}>
            <option value="">Use a reusable rule…</option>
            {rules.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} ({typeName(r.transform_type)})
              </option>
            ))}
          </select>
          <button type="button" className="btn btn--secondary btn--sm" disabled={!picked} onClick={() => rules.filter((r) => r.id === picked).forEach(onPick)}>
            Use rule
          </button>
        </span>
      )}
      {canSave && !naming && (
        <span className="actions actions--start">
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setNaming(true)}>
            Save as reusable rule
          </button>
        </span>
      )}
      {canSave && naming && (
        <form
          className="stack stack--tight"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <input
            type="text"
            className="transform-cell__rule-input"
            aria-label="Name of the reusable rule"
            placeholder="Name, unique in this project"
            required
            maxLength={128}
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {error && (
            <span className="source-cell__error" role="alert">
              {error}
            </span>
          )}
          <span className="actions">
            <button type="button" className="btn btn--secondary btn--sm" disabled={busy} onClick={() => setNaming(false)}>
              Cancel
            </button>
            <button type="submit" className="btn btn--primary btn--sm" disabled={busy}>
              {busy ? "Saving…" : "Save rule"}
            </button>
          </span>
        </form>
      )}
    </div>
  );
}
