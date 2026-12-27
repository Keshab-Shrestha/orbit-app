/**
 * Lean Cursor mode (ADR-127). Agent options keep the owner's personal Cursor setup (user rules,
 * team rules, plugins) out of Orbit chats. Nothing here writes ~/.cursor.
 * Project rules, the project's mcp.json, managed (mdm) policy and Orbit's own MCP servers stay.
 */
import type { AgentOptions, SettingSource } from "@cursor/sdk";

export const CURSOR_LEAN_ENV = "ORBIT_CURSOR_LEAN";

/** The SDK loads no CLI settings unless `settingSources` is supplied. */
export const CURSOR_INHERIT_SETTING_SOURCES = [
  "project",
  "user",
  "team",
  "mdm",
  "plugins",
] as const satisfies ReadonlyArray<SettingSource>;

/** `mdm` stays: managed rules can be the owner's or the organization's policy. */
export const CURSOR_LEAN_SETTING_SOURCES = [
  "project",
  "mdm",
] as const satisfies ReadonlyArray<SettingSource>;

/** Pure. Swaps the setting sources for the lean set; everything else stays. */
export function applyCursorLeanOptions(options: AgentOptions): AgentOptions {
  return {
    ...options,
    local: { ...options.local, settingSources: [...CURSOR_LEAN_SETTING_SOURCES] },
  };
}
