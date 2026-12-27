/**
 * Lean provider mode (ADR-127). Shared mode resolution for provider packages. Each provider
 * keeps its own lean switches; this file only decides lean or inherit.
 */
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export type LeanConfigMode = "lean" | "inherit";
export type LeanConfigModeSource = "env" | "setting" | "default";

/** Reads `ORBIT_<P>_LEAN` once. `0` inherits, `1` is lean, anything else is ignored. */
export const leanEnvOverride = (name: string) =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Effect.orDie,
    Effect.map((value): LeanConfigMode | undefined => {
      const trimmed = value.trim();
      return trimmed === "0" ? "inherit" : trimmed === "1" ? "lean" : undefined;
    }),
  );

/** Env beats setting. An unreadable setting (undefined) inherits, as before lean mode. */
export function resolveLeanConfigMode(input: {
  readonly envOverride: LeanConfigMode | undefined;
  readonly inheritPersonalConfig: boolean | undefined;
}): { readonly mode: LeanConfigMode; readonly source: LeanConfigModeSource } {
  if (input.envOverride !== undefined) return { mode: input.envOverride, source: "env" };
  if (input.inheritPersonalConfig === undefined) return { mode: "inherit", source: "default" };
  return { mode: input.inheritPersonalConfig ? "inherit" : "lean", source: "setting" };
}
