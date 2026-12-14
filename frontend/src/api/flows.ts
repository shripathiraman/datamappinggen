import type { FlowTemplate } from "./types";

/** "1. UI → API → DB inside one app", or "Blank" for a flow without a template. */
export const scenarioLabel = (scenario: number | null, templates: FlowTemplate[] | null) => {
  if (scenario === null) return "Blank";
  const t = templates?.find((x) => x.scenario === scenario);
  return t ? `${scenario}. ${t.name}` : `Scenario ${scenario}`;
};
