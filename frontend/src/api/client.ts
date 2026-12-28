// Thin fetch wrapper. Sends the session cookie and echoes the CSRF cookie on writes (ADR-0004).

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The parsed error body, for callers that need more than the message (e.g. a list of blockers). */
    readonly body: unknown = null,
  ) {
    super(message);
  }
}

const CSRF_COOKIE = "dmg_csrf";
const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

function readCookie(name: string): string | undefined {
  return document.cookie
    .split("; ")
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();
export function onUnauthorized(fn: Listener): () => void {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}

function messageFrom(body: unknown, status: number): string {
  if (body && typeof body === "object" && "detail" in body) {
    const detail = (body as { detail: unknown }).detail;
    if (typeof detail === "string") return detail;
    if (detail && typeof detail === "object" && "message" in detail && typeof detail.message === "string") {
      return detail.message;
    }
    if (Array.isArray(detail) && detail[0]?.msg) {
      return String(detail[0].msg).replace(/^Value error, /, "");
    }
  }
  return status >= 500 ? "The server hit an error. Try again in a moment." : "Request failed";
}

/** `file` sends the bytes as the request body (uploads); otherwise `body` is sent as JSON. */
export async function api<T>(path: string, init: { method?: string; body?: unknown; file?: Blob } = {}): Promise<T> {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { Accept: "application/json" };
  if (init.file !== undefined) headers["Content-Type"] = "application/octet-stream";
  else if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (!SAFE.has(method)) {
    const csrf = readCookie(CSRF_COOKIE);
    if (csrf) headers["X-CSRF-Token"] = decodeURIComponent(csrf);
  }
  const res = await fetch(`/api${path}`, {
    method,
    headers,
    credentials: "same-origin",
    body: init.file ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
  });
  if (res.status === 204) return undefined as T;
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && path !== "/auth/login") unauthorizedListeners.forEach((fn) => fn());
    throw new ApiError(res.status, messageFrom(body, res.status), body);
  }
  return body as T;
}

/** What a link points at doesn't exist or is hidden, or its id is no id (422). */
export const isMissing = (err: unknown) => err instanceof ApiError && (err.status === 404 || err.status === 422);

/** A message fit to show the user for any thrown error. */
export function errorText(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong. Try again.";
}
