import type { ImportJob } from "../api/imports";

const count = (n: number) => n.toLocaleString("en-US");

function label(job: ImportJob<unknown>): string {
  if (job.total === null) return "Reading the file…";
  if (job.processed < job.total) return `Checking rows: ${count(job.processed)} of ${count(job.total)}`;
  return job.preview ? "Finishing the preview…" : "Saving…";
}

/** US-504: how far a background import has got. */
export function ImportProgress({ job }: { job: ImportJob<unknown> }) {
  const known = job.total !== null && job.total > 0;
  return (
    <div className="import-progress">
      <progress aria-label="Import progress" max={known ? (job.total ?? undefined) : undefined} value={known ? job.processed : undefined} />
      <p className="muted" aria-live="polite">
        {label(job)}
      </p>
    </div>
  );
}
