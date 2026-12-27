/**
 * Lean Codex mode (ADR-033). Per-thread config overrides keep the owner's personal Codex
 * skills, plugins, apps and MCP servers out of Orbit chats. Nothing here writes ~/.codex.
 * This module sets no `baseInstructions` or `developer_instructions`: that would drop Codex's
 * own coding prompt.
 */
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";

export type CodexConfigMode = "lean" | "inherit";
export type CodexConfigModeSource = "env" | "setting" | "default";

export const CODEX_LEAN_ENV = "ORBIT_CODEX_LEAN";

/** Orbit's own MCP servers; lean mode never disables them. */
export const CODEX_KEPT_MCP_SERVERS: ReadonlyArray<string> = ["orbit", "orbit-direct"];

/**
 * Static switches. web_search, shell/exec, apply_patch, update_plan and multi-agent
 * features are not listed, so they keep their Codex defaults.
 */
export const CODEX_LEAN_FEATURES = {
  "features.plugins": false,
  "features.remote_plugin": false,
  "features.apps": false,
  "features.browser_use": false,
  "features.computer_use": false,
  "features.view_image": false,
  "features.js_repl": false,
  "features.code_mode": false,
} as const;

/** Names read from the owner's effective Codex config. Only these are disabled one by one. */
export interface CodexLeanInventory {
  readonly mcpServerNames: ReadonlyArray<string>;
  readonly pluginNames: ReadonlyArray<string>;
  readonly skillPaths: ReadonlyArray<string>;
  /** True when config/read or skills/list failed; static switches still apply. */
  readonly incomplete: boolean;
}

export interface CodexLeanCounts {
  readonly mcpServers: number;
  readonly plugins: number;
  readonly skills: number;
  readonly features: number;
}

/** Env beats setting. `ORBIT_CODEX_LEAN=0` inherits, `1` is lean, anything else is ignored. */
export const codexLeanEnvOverride = Config.String(CODEX_LEAN_ENV).pipe(
  Config.withDefault(""),
  Effect.orDie,
  Effect.map((value): CodexConfigMode | undefined => {
    const trimmed = value.trim();
    return trimmed === "0" ? "inherit" : trimmed === "1" ? "lean" : undefined;
  }),
);

export function resolveCodexConfigMode(input: {
  readonly envOverride: CodexConfigMode | undefined;
  /** Undefined when no settings service exists (tests). That inherits, as before ADR-033. */
  readonly inheritPersonalConfig: boolean | undefined;
}): { readonly mode: CodexConfigMode; readonly source: CodexConfigModeSource } {
  if (input.envOverride !== undefined) return { mode: input.envOverride, source: "env" };
  if (input.inheritPersonalConfig === undefined) return { mode: "inherit", source: "default" };
  return { mode: input.inheritPersonalConfig ? "inherit" : "lean", source: "setting" };
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const MAX_INVENTORY_ITEMS = 1000;

const keysOf = (value: unknown): ReadonlyArray<string> =>
  isRecord(value) ? Object.keys(value).slice(0, MAX_INVENTORY_ITEMS) : [];

/** Pure: reads the names out of a `config/read` config and a `skills/list` response. */
export function codexLeanInventoryFrom(input: {
  readonly config: unknown;
  readonly skills: unknown;
  readonly incomplete?: boolean;
}): CodexLeanInventory {
  const config = isRecord(input.config) ? input.config : {};
  const groups =
    isRecord(input.skills) && Array.isArray(input.skills.data) ? input.skills.data : [];
  const skillPaths = groups
    .flatMap((group) => (isRecord(group) && Array.isArray(group.skills) ? group.skills : []))
    .flatMap((skill) => (isRecord(skill) && typeof skill.path === "string" ? [skill.path] : []))
    .slice(0, MAX_INVENTORY_ITEMS);
  return {
    mcpServerNames: keysOf(config.mcp_servers),
    pluginNames: keysOf(config.plugins),
    skillPaths: [...new Set(skillPaths)],
    incomplete: input.incomplete ?? false,
  };
}

interface CodexLeanReader<E> {
  readonly request: (
    method: "config/read" | "skills/list",
    params: unknown,
  ) => Effect.Effect<unknown, E>;
}

/**
 * Read-only. `config/read` does not start the inherited MCP servers. A failed read gives an
 * empty, incomplete inventory: the thread still starts, with the static switches only.
 */
export const readCodexLeanInventory = Effect.fn("readCodexLeanInventory")(function* <E>(
  reader: CodexLeanReader<E>,
  cwd: string | undefined,
) {
  const cwdParam = cwd === undefined ? {} : { cwd };
  const config = yield* reader.request("config/read", { ...cwdParam, includeLayers: false }).pipe(
    Effect.map((response) => (isRecord(response) ? response.config : undefined)),
    Effect.catch((cause) =>
      Effect.logWarning("orchestration-v2.codex-lean-inventory-failed", {
        step: "config/read",
        cause: String(cause),
      }).pipe(Effect.as(undefined)),
    ),
  );
  const skills = yield* reader
    .request("skills/list", cwd === undefined ? {} : { cwds: [cwd] })
    .pipe(
      Effect.catch((cause) =>
        Effect.logWarning("orchestration-v2.codex-lean-inventory-failed", {
          step: "skills/list",
          cause: String(cause),
        }).pipe(Effect.as(undefined)),
      ),
    );
  return codexLeanInventoryFrom({
    config,
    skills,
    incomplete: config === undefined || skills === undefined,
  });
});

/**
 * Pure. Folds lean overrides into a thread config.
 * The `mcp_servers` table is one object: it holds the disabled servers and Orbit's own, so no
 * dotted `mcp_servers.<name>` key races with it. Dotted names would also need quoting.
 */
export function applyCodexLeanConfig(
  config: Readonly<Record<string, Schema.Json>>,
  inventory: CodexLeanInventory,
): {
  readonly config: Readonly<Record<string, Schema.Json>>;
  readonly counts: CodexLeanCounts;
} {
  const kept = new Set(CODEX_KEPT_MCP_SERVERS);
  const next: Record<string, Schema.Json> = { ...config };
  const mcpServers: Record<string, Schema.Json> = {};
  if (process.platform === "darwin") {
    for (const key of Object.keys(next)) {
      if (/^mcp_servers\.orbit-plugin-[a-z0-9_-]+$/.test(key)) kept.add(key.slice("mcp_servers.".length));
    }
  }
  for (const name of kept) {
    const key = `mcp_servers.${name}`;
    if (key in next) {
      mcpServers[name] = next[key] as Schema.Json;
      delete next[key];
    }
  }
  const disabledServers = inventory.mcpServerNames.filter((name) => !kept.has(name));
  for (const name of disabledServers) mcpServers[name] = { enabled: false };
  const plugins = Object.fromEntries(
    inventory.pluginNames.map((name) => [name, { enabled: false }] as const),
  );
  Object.assign(next, CODEX_LEAN_FEATURES);
  if (Object.keys(mcpServers).length > 0) next.mcp_servers = mcpServers;
  if (inventory.pluginNames.length > 0) next.plugins = plugins;
  if (inventory.skillPaths.length > 0) {
    next.skills = { config: inventory.skillPaths.map((path) => ({ path, enabled: false })) };
  }
  return {
    config: next,
    counts: {
      mcpServers: disabledServers.length,
      plugins: inventory.pluginNames.length,
      skills: inventory.skillPaths.length,
      features: Object.keys(CODEX_LEAN_FEATURES).length,
    },
  };
}
