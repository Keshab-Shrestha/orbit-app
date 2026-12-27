/** "Worked for 10s" becomes "Used 3 tools · 10s" when the fold hides tool calls. */
export function turnFoldLabel(label: string, toolCount: number | undefined): string {
  if (!toolCount) return label;
  const tools = `Used ${toolCount} ${toolCount === 1 ? "tool" : "tools"}`;
  const duration = /^(?:Worked|Continued) for (.+)$/.exec(label)?.[1];
  return duration ? `${tools} · ${duration}` : tools;
}
