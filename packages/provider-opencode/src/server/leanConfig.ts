/**
 * Lean OpenCode mode (ADR-128). Orbit disconnects the MCP servers of the owner's global OpenCode
 * config on the OpenCode 1.x server that Orbit owns for the chat. Nothing here writes
 * ~/.config/opencode, the environment or OPENCODE_CONFIG_CONTENT, so providers (Ollama and other
 * custom providers too), models and login stay as they are. Orbit's own MCP server and the
 * project's opencode.json servers that the global config does not name stay connected.
 */
import type { OpencodeClient } from "@opencode-ai/sdk/v2";
import * as Effect from "effect/Effect";

import { runOpenCodeSdk } from "./OpenCodeRuntime.ts";

export const OPENCODE_LEAN_ENV = "ORBIT_OPENCODE_LEAN";

export interface OpenCodeLeanMcpCounts {
  /** MCP servers in the global config, without the kept ones. */
  readonly personal: number;
  readonly disconnected: number;
  readonly failed: number;
}

/** Pure. Reads only the `mcp` key of `GET /global/config`; provider keys are never read. */
export function globalMcpServerNames(globalConfig: unknown): ReadonlyArray<string> {
  if (typeof globalConfig !== "object" || globalConfig === null) return [];
  const mcp = (globalConfig as { readonly mcp?: unknown }).mcp;
  if (typeof mcp !== "object" || mcp === null || Array.isArray(mcp)) return [];
  return Object.keys(mcp);
}

/** Pure. The personal servers that are connected now; disabled or failed ones have no tools. */
export function personalMcpServersToDisconnect(input: {
  readonly personal: ReadonlyArray<string>;
  readonly status: unknown;
}): ReadonlyArray<string> {
  const status = (typeof input.status === "object" && input.status !== null ? input.status : {}) as
    Readonly<Record<string, { readonly status?: unknown } | undefined>>;
  return input.personal.filter((name) => status[name]?.status === "connected");
}

/**
 * Read-only inventory, then one disconnect per connected personal server. `keep` holds the names
 * Orbit added itself. A failed disconnect is logged and counted; it never fails the chat.
 */
export const applyOpenCodeLeanMcp = Effect.fn("applyOpenCodeLeanMcp")(function* (
  client: OpencodeClient,
  keep: ReadonlySet<string>,
) {
  const globalConfig = yield* runOpenCodeSdk("global.config.get", (signal) =>
    client.global.config.get({ signal, throwOnError: true }),
  );
  const personal = globalMcpServerNames(globalConfig.data).filter((name) => !keep.has(name));
  if (personal.length === 0) {
    return { personal: 0, disconnected: 0, failed: 0 } satisfies OpenCodeLeanMcpCounts;
  }
  const status = yield* runOpenCodeSdk("mcp.status", (signal) =>
    client.mcp.status(undefined, { signal, throwOnError: true }),
  );
  const targets = personalMcpServersToDisconnect({ personal, status: status.data });
  const results = yield* Effect.forEach(targets, (name) =>
    runOpenCodeSdk("mcp.disconnect", (signal) =>
      client.mcp.disconnect({ name }, { signal, throwOnError: true }),
    ).pipe(
      Effect.as(true),
      Effect.catch((cause) =>
        Effect.logWarning("Could not disconnect a personal OpenCode MCP server.", {
          name,
          detail: cause.detail,
        }).pipe(Effect.as(false)),
      ),
    ),
  );
  const disconnected = results.filter(Boolean).length;
  return {
    personal: personal.length,
    disconnected,
    failed: results.length - disconnected,
  } satisfies OpenCodeLeanMcpCounts;
});
