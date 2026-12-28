import type { Usage } from "./types";

/** How often a field or dataset is used, also in projects the user can't see: the same total as Delete gives. */
export function usageTotals({ usages, hidden_mappings, hidden_flows }: Usage, noun: "field" | "dataset") {
  return {
    // One mapping can use several fields of a dataset (or read one and write another): count it once.
    mappings: new Set(usages.map((u) => u.mapping_id)).size + hidden_mappings,
    flows: new Set(usages.map((u) => u.flow.id)).size + hidden_flows,
    /** BUG-234: empty when nothing is hidden. */
    hidden:
      hidden_mappings === 0
        ? ""
        : `${hidden_mappings} ${hidden_mappings === 1 ? "mapping is" : "mappings are"} in projects you can't see. Ask an admin before you change or delete this ${noun}.`,
  };
}
