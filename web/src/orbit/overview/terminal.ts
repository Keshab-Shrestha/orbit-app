import type { Workspace } from "../api";

export interface TerminalResult {
  readonly lines: ReadonlyArray<string>;
  readonly clear: boolean;
}

export const TERMINAL_COMMANDS = ["help", "ls", "pwd", "git status", "git log", "whoami", "clear"] as const;

/** Runs one allowed mock command. Nothing real runs; unknown input gets a plain message. */
export function runMockCommand(input: string, ws: Workspace, folder: string): TerminalResult {
  const cmd = input.trim().replace(/\s+/g, " ");
  const say = (...lines: string[]): TerminalResult => ({ lines, clear: false });
  switch (cmd) {
    case "":
      return say();
    case "clear":
      return { lines: [], clear: true };
    case "help":
      return say(
        "This is a mock terminal. It runs only these commands:",
        ...TERMINAL_COMMANDS.map((c) => `  ${c}`),
      );
    case "pwd":
      return say(folder);
    case "whoami":
      return say("alex");
    case "ls":
      return say(
        ws.tree.map((node) => (node.kind === "dir" ? `${node.name}/` : node.name)).join("  "),
      );
    case "git status":
      return say(
        `On branch ${ws.branch}`,
        ws.ahead > 0
          ? `Your branch is ahead by ${ws.ahead} commits.`
          : "Your branch is up to date.",
        ...(ws.changes.length === 0
          ? ["nothing to commit, working tree clean"]
          : [
              "Changes not staged for commit:",
              ...ws.changes.map((c) => `  ${c.status}:   ${c.path}`),
            ]),
      );
    case "git log":
      return say(...ws.log.map((c) => `${c.hash} ${c.subject}`));
    default:
      return say(`orbit: "${cmd.slice(0, 60)}" is not allowed here. Type help.`);
  }
}
