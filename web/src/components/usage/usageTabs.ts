/**
 * The Usage page keeps Cost, Tokens and Limits as a saved choice. "Sources" is the one tab that has an address:
 * `/usage?tab=sources` (ADR-101). The old "system" tab opens Activity. Any other value of `tab` shows the saved choice.
 */
export const USAGE_SOURCES_TAB = { value: "sources", label: "Sources" } as const;

export function parseUsageTab(value: unknown): "sources" | "system" | undefined {
  if(value==="system")return value;
  return value === USAGE_SOURCES_TAB.value ? USAGE_SOURCES_TAB.value : undefined;
}
