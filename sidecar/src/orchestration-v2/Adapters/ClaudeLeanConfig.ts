/**
 * Lean Claude mode (ADR-126). Query options keep the owner's personal Claude setup (user
 * settings, CLAUDE.md, skills, agents, plugins, hooks, user MCP servers, claude.ai connectors)
 * out of Orbit chats. Nothing here writes ~/.claude or a custom CLAUDE_CONFIG_DIR.
 * The `claude_code` preset, Orbit's append and project settings stay as they are.
 */
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import type { Options as ClaudeQueryOptions, SettingSource } from "@anthropic-ai/claude-agent-sdk";

export type ClaudeConfigMode = "lean" | "inherit";
export type ClaudeConfigModeSource = "env" | "setting" | "default";

export const CLAUDE_LEAN_ENV = "ORBIT_CLAUDE_LEAN";

/** "user" is left out. Project CLAUDE.md and the project's .claude settings still load. */
export const CLAUDE_LEAN_SETTING_SOURCES: ReadonlyArray<SettingSource> = ["project", "local"];

/** Env beats setting. `ORBIT_CLAUDE_LEAN=0` inherits, `1` is lean, anything else is ignored. */
export const claudeLeanEnvOverride = Config.String(CLAUDE_LEAN_ENV).pipe(
  Config.withDefault(""),
  Effect.orDie,
  Effect.map((value): ClaudeConfigMode | undefined => {
    const trimmed = value.trim();
    return trimmed === "0" ? "inherit" : trimmed === "1" ? "lean" : undefined;
  }),
);

export function resolveClaudeConfigMode(input: {
  readonly envOverride: ClaudeConfigMode | undefined;
  /** Undefined when no settings service exists (tests). That inherits, as before ADR-126. */
  readonly inheritPersonalConfig: boolean | undefined;
}): { readonly mode: ClaudeConfigMode; readonly source: ClaudeConfigModeSource } {
  if (input.envOverride !== undefined) return { mode: input.envOverride, source: "env" };
  if (input.inheritPersonalConfig === undefined) return { mode: "inherit", source: "default" };
  return { mode: input.inheritPersonalConfig ? "inherit" : "lean", source: "setting" };
}

export interface ClaudeLeanInput {
  /** managed-mcp.json already isolates MCP servers and makes Claude reject strict mode. */
  readonly managedMcpConfig: boolean;
}

/**
 * Pure. Adds the lean switches to query options. The env is merged, never replaced: without an
 * env the SDK passes the process env, so that is the base.
 */
export function applyClaudeLeanOptions<O extends Pick<ClaudeQueryOptions, "env">>(
  options: O,
  lean: ClaudeLeanInput,
): O & Pick<ClaudeQueryOptions, "settingSources" | "strictMcpConfig" | "env"> {
  return {
    ...options,
    settingSources: [...CLAUDE_LEAN_SETTING_SOURCES],
    ...(lean.managedMcpConfig ? {} : { strictMcpConfig: true }),
    // claude.ai connectors load outside the MCP config files, so strict mode does not drop them.
    env: { ...(options.env ?? process.env), ENABLE_CLAUDEAI_MCP_SERVERS: "false" },
  };
}
