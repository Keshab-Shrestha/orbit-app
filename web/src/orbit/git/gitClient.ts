export interface GitFile {
  readonly path: string;
  /** What is in the next commit: M, A, D, R, or an empty text. */
  readonly staged: string;
  /** What is not in it yet. ? is a new file and U is a conflict. */
  readonly work: string;
  /** Added and removed lines. A new or binary file has none. */
  readonly stagedLines?: GitLines | undefined;
  readonly workLines?: GitLines | undefined;
}
export interface GitLines { readonly plus: number; readonly minus: number }
export interface GitState {
  readonly repo: true;
  readonly branch: string;
  readonly detached: boolean;
  /** False until the first commit. */
  readonly born: boolean;
  readonly upstream: string;
  readonly ahead: number;
  readonly behind: number;
  readonly files: ReadonlyArray<GitFile>;
  readonly changed: number;
  /** What git started and did not finish. */
  readonly doing: "" | "merge" | "rebase" | "cherry-pick";
  readonly inside: string;
  readonly branches: ReadonlyArray<string>;
  readonly commits: ReadonlyArray<{ readonly id: string; readonly title: string; readonly by: string; readonly when: string; readonly unsent?: boolean }>;
  /** There are older commits than the list holds. */
  readonly more: boolean;
  /** The page of the project on GitHub, or an empty text. */
  readonly github: string;
  readonly stashes: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly remotes: ReadonlyArray<string>;
}
export type GitLook = GitState | { readonly repo: false };
/** One line about a project, for the list of projects. */
export interface GitBrief { readonly id: string; readonly repo: boolean; readonly branch?: string; readonly ahead?: number; readonly behind?: number; readonly changed?: number }
export interface GitPatch { readonly patch: string; /** Not every line is in it. */ readonly cut: boolean }
export interface GitCommit extends GitPatch { readonly id: string; readonly by: string; readonly at: string; readonly parents: number; readonly title: string; readonly text: string }
export type GitRun = { readonly code: number; readonly output: string } | { readonly confirm: string };

async function ask<T>(fields: object, ms: number): Promise<T> {
  const response = await fetch("/api/rag/git", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fields),
    signal: AbortSignal.timeout(ms), cache: "no-store", redirect: "error",
  });
  const text = await response.text();
  const value = (text.startsWith("{") ? JSON.parse(text) : {}) as T & { error?: string };
  if (!response.ok || !text.startsWith("{")) throw new Error(value.error ?? "Git is not available. Restart Orbit web and try again.");
  return value;
}
export const readGit = (project: string, commits?: number) => ask<GitLook>({ action: "state", project, commits }, 40_000);
export const readGitOverview = () => ask<{ readonly projects: ReadonlyArray<GitBrief> }>({ action: "overview" }, 60_000);
export const readGitFile = (project: string, path: string, staged: boolean) => ask<GitPatch>({ action: "file", project, path, staged }, 60_000);
export const readGitCommit = (project: string, commit: string) => ask<GitCommit>({ action: "commit", project, commit }, 40_000);
export const runGit = (project: string, args: ReadonlyArray<string>, confirmed: boolean) =>
  ask<GitRun>({ action: "run", project, args, confirmed }, 180_000);

/** Splits a typed command as a terminal does, with quotes. It gives an error text when a shell would be needed. */
export function readCommand(line: string): { readonly args: string[] } | { readonly error: string } {
  const args: string[] = [];
  let word: string | null = null;
  let quote = "";
  for (let index = 0; index < line.length; index++) {
    const letter = line[index]!;
    if (quote) {
      if (letter === quote) quote = "";
      else if (letter === "\\" && quote === '"' && /["\\]/.test(line[index + 1] ?? "")) word += line[++index]!;
      else word += letter;
    } else if (letter === '"' || letter === "'") {
      quote = letter;
      word ??= "";
    } else if (letter === "\\" && index + 1 < line.length) word = (word ?? "") + line[++index]!;
    else if (/\s/.test(letter)) {
      if (word !== null) args.push(word);
      word = null;
    } else if (/[|;&<>`]/.test(letter)) return { error: "Type one git command at a time, without | ; & < or >." };
    else word = (word ?? "") + letter;
  }
  if (quote) return { error: "A quote is open. Close it and try again." };
  if (word !== null) args.push(word);
  if (args[0] === "git") args.shift();
  return args.length ? { args } : { error: "Type a git command, for example: git status" };
}
/** The command as the owner would type it. */
export const showCommand = (args: ReadonlyArray<string>) =>
  "git " + args.map((arg) => arg.replace(/^:\(top,literal\)/, "")).map((arg) => (/^[\w./:@=+,~^{}-]+$/.test(arg) ? arg : `"${arg.replace(/["\\]/g, "\\$&")}"`)).join(" ");
