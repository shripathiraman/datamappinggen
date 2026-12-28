import { useState } from "react";
import { errorText } from "../api/client";
import type { ProjectRole } from "../api/types";

export interface RoleEntry {
  id: string;
  /** Whose role, or in which project: names it when it can't be saved. */
  name: string;
  role: ProjectRole;
}

/** BUG-233: the roles picked in a list. They wait for the one Save button of that list. */
export function useRolePicks(saved: RoleEntry[]) {
  const [picks, setPicks] = useState<Map<string, ProjectRole>>(new Map());
  const roleOf = (id: string, role: ProjectRole) => picks.get(id) ?? role;
  const forget = (id: string) => setPicks((old) => new Map([...old].filter(([other]) => other !== id)));

  return {
    roleOf,
    forget,
    changed: saved.map((e) => ({ ...e, role: roleOf(e.id, e.role) })).filter((e, i) => e.role !== saved[i]!.role),
    pick(id: string, role: ProjectRole) {
      // Back to the saved role is no pick, so it can't undo what someone else saves later.
      if (saved.some((e) => e.id === id && e.role === role)) forget(id);
      else setPicks((old) => new Map(old).set(id, role));
    },
    /** Saves them one by one. A refused one stays picked and doesn't stop the others; `put` is told about it. */
    async save(changes: RoleEntry[], put: (change: RoleEntry, refused: boolean) => Promise<void>) {
      const failed: string[] = [];
      let done = 0;
      for (const change of changes) {
        try {
          await put(change, failed.length > 0);
          forget(change.id);
          done += 1;
        } catch (e) {
          failed.push(`${change.name}: ${errorText(e)}`);
        }
      }
      return { done, error: failed.join(" ") || null };
    },
  };
}
