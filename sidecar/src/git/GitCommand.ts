// Which git commands the Git page may run, and which ones the owner confirms first. The list of arguments goes to git as it is. No shell reads it.

/** Each of these works without a terminal. `config`, `submodule` and `bisect` can start other programs, so they are not here. */
const COMMANDS = new Set([
  "add", "blame", "branch", "checkout", "cherry-pick", "clean", "commit", "describe", "diff", "fetch", "init", "log", "ls-files", "ls-remote",
  "merge", "merge-base", "mv", "pull", "push", "rebase", "reflog", "remote", "reset", "restore", "rev-parse", "revert", "rm", "shortlog", "show",
  "stash", "status", "switch", "tag",
]);
/** Options that start a program, or write over a file, that the caller names. */
const PROGRAM_OPTIONS = ["--exec", "--upload-pack", "--receive-pack", "--ext-diff", "--output"];
export const GIT_ARGS_MAX = 60;

export type GitCheck = { readonly refuse: string } | { readonly confirm: string } | null;

const nameOf = (arg: string) => arg.split("=", 1)[0]!;
/** Git also takes the start of a long option, for example --har for --hard. */
const long = (args: readonly string[], option: string, least = 4) =>
  args.some((arg) => arg.startsWith("--") && nameOf(arg).length >= least && option.startsWith(nameOf(arg)));
/** A short option, alone or in a group such as -fd. */
const short = (args: readonly string[], letters: string) =>
  args.some((arg) => /^-[a-zA-Z]+/.test(arg) && [...letters].some((letter) => arg.slice(1).includes(letter)));

function danger(command: string, rest: readonly string[]): string | null {
  const end = rest.indexOf("--");
  const options = end < 0 ? rest : rest.slice(0, end);
  const sub = rest.find((arg) => !arg.startsWith("-"));
  const force = long(options, "--force") || short(options, "f");
  switch (command) {
    case "push":
      if (long(options, "--delete") || short(options, "d") || rest.some((arg) => /^:./.test(arg))) return "This deletes a branch or tag on the remote.";
      if (force || long(options, "--force-with-lease") || options.some((arg) => arg.startsWith("--force")) || rest.some((arg) => arg.startsWith("+"))) return "This can replace commits on the remote. Others can lose work.";
      return long(options, "--mirror") || long(options, "--prune") ? "This can delete branches on the remote." : null;
    case "reset":
      return long(options, "--hard") || long(options, "--merge") || long(options, "--keep") ? "This throws away changes that you did not commit." : null;
    case "clean":
      return long(options, "--dry-run") || short(options, "n") ? null : "This deletes files that git does not track. You cannot get them back.";
    case "checkout":
      // `git checkout file` throws changes away and looks the same as a branch change.
      return (short(options, "b") || long(options, "--track")) && !force && !options.some((arg) => arg.startsWith("-B")) ? null : "This can throw away changes in files. To change branch, git switch is safer.";
    case "switch":
      return force || long(options, "--discard-changes") || short(options, "C") || long(options, "--force-create") ? "This can throw away changes that you did not commit." : null;
    case "restore":
      return (long(options, "--staged") || short(options, "S")) && !long(options, "--worktree") && !short(options, "W") ? null : "This throws away changes in these files.";
    case "branch":
      return force || short(options, "dDMC") || long(options, "--delete") ? "This deletes or replaces a branch." : null;
    case "tag":
      return force || short(options, "d") || long(options, "--delete") ? "This deletes or replaces a tag." : null;
    case "stash":
      return sub === "drop" || sub === "clear" ? "This deletes saved changes. You cannot get them back easily." : null;
    case "rm":
      return long(options, "--cached") ? null : "This deletes these files.";
    case "mv":
      return force ? "This can replace a file." : null;
    case "rebase":
      return ["--continue", "--abort", "--skip", "--quit"].some((option) => options.includes(option)) ? null : "This writes your commits again. Do not do it for commits that others already have.";
    case "commit":
      return long(options, "--amend") ? "This replaces your last commit. Do not do it when you already pushed that commit." : null;
    case "remote":
      return sub === "remove" || sub === "rm" || sub === "set-url" ? "This changes where this project is uploaded." : null;
    case "reflog":
      return sub === "expire" || sub === "delete" ? "This deletes the history that git uses to get work back." : null;
    default:
      return null;
  }
}

export function checkGit(args: readonly string[]): GitCheck {
  const [command, ...rest] = args;
  if (!command) return { refuse: "Type a git command, for example: git status" };
  if (args.some((arg) => arg.includes("\0"))) return { refuse: "This command has a character that git cannot read." };
  if (command.startsWith("-")) return { refuse: "Start with the command, for example: git status" };
  if (!COMMANDS.has(command)) return { refuse: `Orbit does not run "git ${command}" here. Use the terminal in Workspace for it.` };
  const end = rest.indexOf("--");
  const options = end < 0 ? rest : rest.slice(0, end);
  if (PROGRAM_OPTIONS.some((option) => long(options, option)) || (command === "rebase" && short(options, "x")))
    return { refuse: "Orbit does not run git options that start another program or write to another file. Use the terminal in Workspace for it." };
  const why = danger(command, rest);
  return why ? { confirm: why } : null;
}

export interface GitFile {
  readonly path: string;
  /** What is in the next commit: M, A, D, R, or an empty text. */
  readonly staged: string;
  /** What is not in the next commit. ? is a new file and U is a conflict. */
  readonly work: string;
}

/** Reads `git status --porcelain=v2 --branch -z`. */
export function readStatus(text: string) {
  const files: GitFile[] = [];
  let branch = "";
  let upstream = "";
  let ahead = 0;
  let behind = 0;
  let born = true;
  const rows = text.split("\0");
  const mark = (letter: string | undefined) => (!letter || letter === "." ? "" : letter);
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!;
    if (row.startsWith("# branch.head ")) branch = row.slice(14);
    else if (row.startsWith("# branch.oid ")) born = row.slice(13) !== "(initial)";
    else if (row.startsWith("# branch.upstream ")) upstream = row.slice(18);
    else if (row.startsWith("# branch.ab ")) {
      const counts = /\+(\d+) -(\d+)/.exec(row);
      ahead = Number(counts?.[1] ?? 0);
      behind = Number(counts?.[2] ?? 0);
    } else if (row.startsWith("? ")) files.push({ path: row.slice(2), staged: "", work: "?" });
    else if (/^[12u] /.test(row)) {
      const skip = row[0] === "1" ? 8 : row[0] === "2" ? 9 : 10;
      const path = row.split(" ").slice(skip).join(" ");
      files.push(row[0] === "u" ? { path, staged: "", work: "U" } : { path, staged: mark(row[2]), work: mark(row[3]) });
      // A renamed file has its old name in the next row.
      if (row[0] === "2") index++;
    }
  }
  const detached = branch === "(detached)";
  return { branch: detached ? "" : branch, detached, born, upstream, ahead, behind, files };
}

/** Reads `git diff --numstat -z`: the added and removed lines of each file. A binary file has no numbers. */
export function readCounts(text: string): ReadonlyMap<string, { readonly plus: number; readonly minus: number }> {
  const counts = new Map<string, { plus: number; minus: number }>();
  const rows = text.split("\0");
  for (let index = 0; index < rows.length; index++) {
    const [plus = "", minus = "", name] = rows[index]!.split("\t");
    if (name === undefined) continue;
    // A renamed file has an empty name here. Its old and new names are the next two rows.
    const path = name || rows[(index += 2)];
    if (path && /^\d+$/.test(plus) && /^\d+$/.test(minus)) counts.set(path, { plus: Number(plus), minus: Number(minus) });
  }
  return counts;
}

/** The page of a repository on GitHub, without a name or password. Other hosts give an empty text. */
export function githubPage(remote: string): string {
  const found = /^(?:https?:\/\/(?:[^@/\s]+@)?|ssh:\/\/git@|git@)github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(remote.trim());
  return found ? `https://github.com/${found[1]}/${found[2]}` : "";
}

/** Takes out colors and control characters, and a password in an address. */
export const cleanOutput = (text: string): string =>
  // oxlint-disable-next-line no-control-regex -- the output of git can hold terminal codes
  text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/[^\n]*\r(?!\n)/g, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").replace(/(\w:\/\/)[^@/\s]+@/g, "$1").trimEnd();
