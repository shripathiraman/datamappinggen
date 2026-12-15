import { Download } from "lucide-react";
import type { ImportJob } from "../api/imports";

/** US-504 AC1: download the rejected rows as uploaded, plus an `error` column with the reasons. */
export function ErrorReportLink({ job }: { job: ImportJob<unknown> }) {
  if (!job.error_report_url) return null;
  const rows = job.error_rows === 1 ? "1 row" : `${job.error_rows.toLocaleString("en-US")} rows`;
  return (
    <div className="import-report">
      <a className="btn btn--secondary" href={job.error_report_url} download>
        <Download aria-hidden size={18} />
        Download {rows} with errors
      </a>
      <p className="muted">Same columns as your file plus an error column. Fix the rows, then upload that file again.</p>
    </div>
  );
}
