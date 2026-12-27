import type { GoalPortion } from "@orbit/contracts";
const workerColors = [
  "[--agent-ink:#006c65] dark:[--agent-ink:#72dfcf]",
  "[--agent-ink:#934620] dark:[--agent-ink:#ffb58c]",
  "[--agent-ink:#285ca2] dark:[--agent-ink:#91c2ff]",
  "[--agent-ink:#9d3666] dark:[--agent-ink:#f7a4cb]",
  "[--agent-ink:#526b21] dark:[--agent-ink:#c0dc88]",
  "[--agent-ink:#875d00] dark:[--agent-ink:#edc570]",
];

export const managerColor = "[--agent-ink:#6942a0] dark:[--agent-ink:#c9adff]";

// Allocate once per identity in the roster, including portions that have not started.
export function portionColors(portions: readonly Pick<GoalPortion, "agentId">[]) {
  const colors = new Map<string, string>();
  return portions.map(({ agentId }) => {
    const color = colors.get(agentId) ?? workerColors[colors.size % workerColors.length]!;
    colors.set(agentId, color);
    return color;
  });
}
