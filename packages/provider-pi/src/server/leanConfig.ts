/**
 * Lean Pi mode (ADR-127). Launch flags keep the owner's personal Pi skills and prompt templates
 * out of Orbit chats. Nothing here writes ~/.pi. Orbit's extension (--extension) and the
 * project's context files (AGENTS.md) still load, so --no-extensions and --no-context-files
 * are never added.
 */
export const PI_LEAN_ENV = "ORBIT_PI_LEAN";

/** Each lean flag with its short alias, as listed in PI_ARGUMENTS_WITHOUT_VALUES. */
const PI_LEAN_FLAGS: ReadonlyArray<readonly [flag: string, alias: string]> = [
  ["--no-skills", "-ns"],
  ["--no-prompt-templates", "-np"],
];

/** Pure. Appends the lean flags the args do not already hold (long or short form). */
export function applyPiLeanArgs(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const missing = PI_LEAN_FLAGS.filter(
    ([flag, alias]) => !args.includes(flag) && !args.includes(alias),
  ).map(([flag]) => flag);
  return [...args, ...missing];
}
