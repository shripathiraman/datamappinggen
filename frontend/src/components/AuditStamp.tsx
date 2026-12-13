import type { AuditInfo } from "../api/types";

const fmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function Who({ name }: { name: string | undefined }) {
  return name ? <code>{name}</code> : <span className="muted">system setup</span>;
}

/** US-104: who created and last changed a record, and when. Reused by every detail view. */
export function AuditStamp({ audit }: { audit: AuditInfo }) {
  return (
    <dl className="audit" aria-label="Record history">
      <div>
        <dt>Created</dt>
        <dd>
          <time dateTime={audit.created_at}>{fmt.format(new Date(audit.created_at))}</time> by{" "}
          <Who name={audit.created_by?.username} />
        </dd>
      </div>
      <div>
        <dt>Last changed</dt>
        <dd>
          <time dateTime={audit.updated_at}>{fmt.format(new Date(audit.updated_at))}</time> by{" "}
          <Who name={audit.updated_by?.username} />
        </dd>
      </div>
    </dl>
  );
}
