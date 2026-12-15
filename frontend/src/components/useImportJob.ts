import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import { importJobUrl, type ImportJob } from "../api/imports";

const FIRST_POLL_MS = 200;
const MAX_POLL_MS = 1000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Thrown when the component went away while its import was running; nothing to show. */
class Unmounted extends Error {}

// A poll that fails on the way (network blip, proxy restart) is retried this many times before
// giving up: the import keeps running on the server either way.
const POLL_RETRIES = 5;

const transient = (e: unknown) => !(e instanceof ApiError) || e.status >= 500;

async function poll<R>(job: ImportJob<R>): Promise<ImportJob<R>> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await api<ImportJob<R>>(importJobUrl(job.id));
    } catch (e) {
      if (!transient(e) || attempt > POLL_RETRIES) {
        throw new ApiError(
          e instanceof ApiError ? e.status : 0,
          `Lost track of the ${job.preview ? "preview" : "import"}; it may still be running. Check the result before uploading the file again.`,
        );
      }
      await sleep(MAX_POLL_MS * attempt);
    }
  }
}

/**
 * US-504: start an import job and poll it until it finishes. `progress` is the job while it
 * runs (for ImportProgress) and null otherwise. `run` resolves with the finished job, or throws
 * an ApiError carrying the job's reason when it failed.
 */
export function useImportJob<R>() {
  const [progress, setProgress] = useState<ImportJob<R> | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(async (url: string, file: File): Promise<ImportJob<R>> => {
    try {
      let job = await api<ImportJob<R>>(url, { method: "POST", file });
      let delay = FIRST_POLL_MS;
      while (job.status === "queued" || job.status === "running") {
        if (!mounted.current) throw new Unmounted();
        setProgress(job);
        await sleep(delay);
        delay = Math.min(MAX_POLL_MS, Math.round(delay * 1.5));
        if (!mounted.current) throw new Unmounted();
        job = await poll(job);
      }
      if (job.status === "failed") throw new ApiError(422, job.error ?? "The import failed. Nothing was saved.");
      return job;
    } finally {
      if (mounted.current) setProgress(null);
    }
  }, []);

  return { run, progress, isUnmounted: (e: unknown) => e instanceof Unmounted };
}
