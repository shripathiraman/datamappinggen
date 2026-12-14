/**
 * Field path grammar (ADR-0002, US-204), mirrored from backend/src/catalogue/paths.py so the
 * add-field dialog can preview what a path creates. The server stays the authority.
 */

export interface Segment {
  name: string;
  isArray: boolean;
}

const BARE = /^[A-Za-z0-9_$-]$/;
const BARE_NAME = /^[A-Za-z0-9_$-]+$/;
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;

export type Parsed = { ok: true; segments: Segment[] } | { ok: false; error: string };

/** True when the text is meant as a path rather than a plain name. */
export function looksLikePath(text: string): boolean {
  return /[.[\]"]/.test(text.trim());
}

export function parsePath(text: string): Parsed {
  const path = text.trim();
  const fail = (error: string): Parsed => ({ ok: false, error });
  if (!path) return fail("Path is empty");
  const lead = text.length - text.trimStart().length; // positions count from what the user typed
  const segments: Segment[] = [];
  const n = path.length;
  let i = 0;
  for (;;) {
    const start = i;
    let name: string;
    if (path.charAt(i) === '"') {
      i += 1;
      let chars = "";
      for (;;) {
        if (i >= n) return fail(`Quote opened at position ${start + 1 + lead} is never closed`);
        const c = path.charAt(i);
        if (c === "\\") {
          if (i + 1 >= n || !'"\\'.includes(path.charAt(i + 1))) return fail(`Backslash at position ${i + 1 + lead} must be followed by " or \\`);
          chars += path.charAt(i + 1);
          i += 2;
        } else if (c === '"') {
          i += 1;
          break;
        } else {
          if (CONTROL.test(c)) return fail(`Position ${i + 1 + lead} has a line break, tab or control character`);
          chars += c;
          i += 1;
        }
      }
      if (!chars.trim()) return fail(`Quoted name at position ${start + 1 + lead} is empty`);
      if (chars !== chars.trim()) return fail(`Quoted name at position ${start + 1 + lead} starts or ends with a space`);
      name = chars;
    } else {
      while (i < n && BARE.test(path.charAt(i))) i += 1;
      name = path.slice(start, i);
      if (!name) {
        if (i >= n) return fail("Path ends with a dot; add the last name after it");
        const c = path.charAt(i);
        if (c === ".") return fail(`Empty name at position ${i + 1 + lead}: ${i === 0 ? "path starts with a dot" : "two dots in a row"}`);
        if (c === "[") return fail(`'[' at position ${i + 1 + lead} needs a name before it`);
        return fail(unexpected(c, i + lead));
      }
    }
    if (name.length > 256) return fail(`Name at position ${start + 1 + lead} is longer than 256 characters`);
    let isArray = false;
    if (path.charAt(i) === "[") {
      if (path.slice(i, i + 2) !== "[]") {
        return fail(
          i + 1 < n && path.slice(i + 1).includes("]")
            ? `Position ${i + 1 + lead}: write arrays as name[] with nothing inside the brackets`
            : `'[' at position ${i + 1 + lead} isn't closed; arrays are written as name[]`,
        );
      }
      isArray = true;
      i += 2;
    }
    segments.push({ name, isArray });
    if (i >= n) return { ok: true, segments };
    if (path.charAt(i) !== ".") return fail(unexpected(path.charAt(i), i + lead));
    i += 1;
    if (i >= n) return fail("Path ends with a dot; add the last name after it");
  }
}

function unexpected(c: string, i: number): string {
  if (c === "]") return `']' at position ${i + 1} has no matching '['`;
  const shown = c === " " ? "A space" : `'${c}'`;
  return `${shown} at position ${i + 1} isn't allowed in a plain name; wrap the name in double quotes, e.g. "Customer Name"`;
}

/** One segment as the server stores it: bare when possible, else quoted; `[]` for arrays. */
export function segmentText({ name, isArray }: Segment): string {
  const seg = BARE_NAME.test(name) ? name : `"${name.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  return isArray ? `${seg}[]` : seg;
}

/** Canonical path of each prefix: `a`, `a.b[]`, `a.b[].c`. */
export function prefixes(segments: Segment[]): string[] {
  const out: string[] = [];
  segments.forEach((s, k) => out.push(k === 0 ? segmentText(s) : `${out[k - 1]}.${segmentText(s)}`));
  return out;
}
