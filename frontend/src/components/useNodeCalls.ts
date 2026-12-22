import { useState } from "react";
import { errorText } from "../api/client";
import { mappingDrop, type NodeCall } from "../api/nodes";
import type { Flow, MappingDropDetail } from "../api/types";

/**
 * Runs node calls and, when one would delete mappings (AC2), holds it until the user confirms
 * the list. `pending` drives a {@link MappingWarning}.
 */
export function useNodeCalls(onFlow: (f: Flow, message: string) => void) {
  const [pending, setPending] = useState<{ detail: MappingDropDetail; call: NodeCall; done: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(call: NodeCall, done: string, confirm?: number): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const flow = await call(confirm);
      setPending(null);
      onFlow(flow, done);
      return true;
    } catch (err) {
      const drop = mappingDrop(err);
      if (drop) setPending({ detail: drop, call, done });
      else {
        setPending(null);
        setError(errorText(err));
      }
      return false;
    } finally {
      setBusy(false);
    }
  }

  return {
    busy,
    error,
    pending,
    run: (call: NodeCall, done: string) => run(call, done),
    confirm: () => (pending ? run(pending.call, pending.done, pending.detail.confirm_count) : Promise.resolve(false)),
    cancel: () => setPending(null),
    clearError: () => setError(null),
  };
}

export type NodeCalls = ReturnType<typeof useNodeCalls>;
