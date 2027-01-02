// @effect-diagnostics nodeBuiltinImport:off -- Git worktree paths on the local Mac host.
import { gitPath } from "../desktopHost.ts";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { BugBot, BugCase, BotIssue } from "@orbit/shared/bugBot";
import { fetch } from "undici";
import { execute, home, workspaceHold } from "../background/MacResources.ts";
import { digest } from "./OperationStore.ts";

export class BotProblem {
  readonly _tag = "BotProblem";
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}
export function requireBot(ok: unknown, message: string): asserts ok {
  if (!ok) throw new BotProblem(message);
}
export const explain = (e: unknown) =>
  e instanceof BotProblem
    ? e.message
    : "Could not verify the checkout or connection. Check access and try again.";
export async function git(cwd: string, ...args: string[]) {
  return (
    await execute(gitPath(), ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
      cwd,
      windowsHide: true,
      timeout: 30000,
      maxBuffer: 2_000_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    })
  ).stdout.trim();
}
export function githubRepo(remote: string) {
  return (
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(
      remote,
    )?.[1] ?? ""
  );
}
export async function identify(root: string) {
  requireBot(
    (await realpath(await git(root, "rev-parse", "--show-toplevel"))) === (await realpath(root)),
    "Choose a Git repository root.",
  );
  const base = await git(root, "symbolic-ref", "--short", "HEAD").catch(() => "");
  requireBot(base && !base.startsWith("-"), "Check out a named base branch first.");
  const remote = await git(root, "remote", "get-url", "origin").catch(() => "");
  const repo = githubRepo(remote);
  return { base, repo };
}
export async function assertRoot(bot: BugBot) {
  const hold = await workspaceHold(bot.root);
  requireBot(!hold, hold || "Workspace unavailable.");
  const origin = (await identify(bot.root)).repo;
  requireBot(origin === bot.repo, "The project remote changed. Review the bot configuration.");
}
export async function createCheckout(
  bot: BugBot,
  run: BugCase,
  folder = join(home, "bot-worktrees"),
) {
  const base = await git(bot.root, "rev-parse", "--verify", "refs/heads/" + bot.base + "^{commit}");
  const branch = "orbit/bug-" + run.id;
  const path = join(folder, run.id);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const existing = await lstat(path).catch((e) => {
    if (e.code !== "ENOENT") throw e;
    return null;
  });
  if (existing) {
    requireBot(
      existing.isDirectory() && (await git(path, "rev-parse", "HEAD")) === base,
      "Inspect the existing bot worktree before continuing.",
    );
  } else await git(bot.root, "worktree", "add", "-b", branch, path, base);
  return { base, branch, path: await realpath(path) };
}
export async function inspect(bot: BugBot, run: BugCase) {
  const path = run.path;
  requireBot(
    path && run.branch && run.base && (await realpath(path)) === path,
    "Restore the original worktree.",
  );
  const common = (dir: string) =>
    git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir");
  requireBot(
    (await common(path)) === (await common(bot.root)) &&
      (await git(path, "symbolic-ref", "--short", "HEAD")) === run.branch,
    "The checkout or branch changed.",
  );
  requireBot(
    !(await git(path, "status", "--porcelain", "--untracked-files=normal")),
    "The bot checkout has uncommitted files. Inspect the agent chat before retrying.",
  );
  const head = await git(path, "rev-parse", "HEAD");
  if (head !== run.base) {
    requireBot(
      (await git(path, "rev-list", "--parents", "-n", "1", head)) === head + " " + run.base,
      "Expected one isolated fix commit based on the recorded revision.",
    );
    requireBot(
      await git(path, "diff", "--name-only", run.base, head),
      "The candidate has no changes.",
    );
  }
  return head;
}
export function issueKey(bot: BugBot, issue: BotIssue) {
  return digest([
    bot.repo.toLowerCase() || bot.root,
    issue.number || issue.title.toLowerCase().trim().replace(/\s+/g, " "),
  ]);
}
export async function github(bot: BugBot) {
  requireBot(
    bot.repo && !bot.repo.endsWith("/.") && !bot.repo.endsWith("/.."),
    "Configure a GitHub origin for this project.",
  );
  const { AsyncEntry } = await import("@napi-rs/keyring");
  const saved = JSON.parse(
    (await new AsyncEntry(
      "dev.orbit.app.issues",
      JSON.stringify([home, bot.project, "github", bot.repo]),
    ).getPassword()) || "{}",
  );
  requireBot(
    saved.target === bot.repo && saved.token,
    "Connect " + bot.repo + " in the project issue tracker first.",
  );
  return async <T>(path: string, body?: object): Promise<T> => {
    const response = await fetch("https://api.github.com/repos/" + bot.repo + path, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(12000),
      headers: {
        Authorization: "Bearer " + saved.token,
        "User-Agent": "Orbit-Mac",
        "Content-Type": "application/json",
        Accept: "application/vnd.github+json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    requireBot(
      response.ok,
      "GitHub returned " + response.status + ". Check the repository and tracker permissions.",
    );
    return (await response.json()) as T;
  };
}
type Issue = {
  number: number;
  title: string;
  body: string | null;
  state: string;
  pull_request?: unknown;
  assignees: { login: string }[];
};
function report(bot: BugBot, issue: Issue): BotIssue {
  requireBot(
    !issue.pull_request && issue.state === "open",
    "Choose an open issue, not a pull request.",
  );
  return {
    number: issue.number,
    title: issue.title.slice(0, 250),
    body: (issue.body ?? "").slice(0, 6000),
    link: "https://github.com/" + bot.repo + "/issues/" + issue.number,
    owner: issue.assignees.map((a) => a.login).join(", "),
  };
}
export async function readIssue(bot: BugBot, n: number) {
  const api = await github(bot);
  return report(bot, await api<Issue>("/issues/" + n));
}
export async function scanIssues(bot: BugBot) {
  const api = await github(bot);
  requireBot(bot.label, "Choose a label before scanning.");
  const issues = await api<Issue[]>(
    "/issues?state=open&sort=updated&per_page=50&labels=" + encodeURIComponent(bot.label),
  );
  return issues.filter((x) => !x.pull_request).map((x) => report(bot, x));
}
export async function checkOwnership(bot: BugBot, run: BugCase) {
  if (!run.issue.number) return;
  const issue = await readIssue(bot, run.issue.number);
  requireBot(
    !issue.owner,
    "Already assigned to " + issue.owner + ". Verify the existing work first.",
  );
  requireBot(
    issue.body === run.issue.body && issue.title === run.issue.title,
    "The report changed. Refresh the issue and review its scope.",
  );
  const api = await github(bot);
  const timeline = await api<
    { source?: { issue?: { pull_request?: unknown; state: string; number: number } } }[]
  >("/issues/" + issue.number + "/timeline?per_page=100");
  requireBot(
    timeline.length < 100,
    "Long issue history. Check existing PRs manually before proceeding.",
  );
  const existing = timeline.find(
    (x) => x.source?.issue?.pull_request && x.source.issue.state === "open",
  );
  requireBot(
    !existing,
    "An open pull request references this issue. Check PR #" +
      existing?.source?.issue?.number +
      " before continuing.",
  );
}
type Pull = {
  number: number;
  head: { sha: string; ref: string; repo?: { full_name: string } };
  base: { ref: string };
  state: string;
  merged_at?: string | null;
};
export async function preview(bot: BugBot, run: BugCase) {
  await assertRoot(bot);
  requireBot(
    run.status === "ready" &&
      run.head &&
      run.head === run.reviewed &&
      run.base &&
      run.path &&
      run.branch &&
      (await inspect(bot, run)) === run.head,
    "The candidate needs new review.",
  );
  const flags = ["--no-ext-diff", "--no-textconv", "--no-renames", "--no-color"];
  const files = await git(run.path, "diff", ...flags, "--numstat", "-z", run.base, run.head);
  for (const row of files.split("\0").filter(Boolean)) {
    const name = row.split("\t").slice(2).join("\t");
    requireBot(
      !row.startsWith("-\t") &&
        !/(?:^|\/)(?:\.env(?:\..*)?|id_rsa|id_ed25519|credentials\.json|.*\.(?:p12|pem|key))$/i.test(
          name,
        ),
      "Binary or potentially sensitive file. Review this change locally.",
    );
  }
  const diff = await git(run.path, "diff", ...flags, run.base, run.head);
  requireBot(
    diff.length <= 150000,
    "Review this large change locally. Automatic publication is unavailable.",
  );
  return (await git(run.path, "log", "-1", "--format=fuller", run.head)) + "\n\n" + diff;
}
function linkedPR(bot: BugBot, run: BugCase, pr: Pull) {
  const head = pr.head.sha;
  requireBot(
    head === run.reviewed &&
      pr.head.ref === run.branch &&
      pr.base.ref === bot.base &&
      pr.head.repo?.full_name.toLowerCase() === bot.repo.toLowerCase(),
    "PR differs from the reviewed candidate. Inspect it on GitHub.",
  );
  return {
    url: "https://github.com/" + bot.repo + "/pull/" + pr.number,
    number: pr.number,
    head,
    state: pr.merged_at ? "merged" : pr.state,
    checks: "Waiting for checks",
    checked: 0,
  };
}
export async function findDraft(bot: BugBot, run: BugCase) {
  requireBot(run.branch && run.reviewed, "Missing reviewed branch.");
  const api = await github(bot);
  const pulls = await api<Pull[]>(
    "/pulls?state=all&head=" + encodeURIComponent(bot.repo.split("/")[0] + ":" + run.branch),
  );
  requireBot(pulls.length <= 1, "Multiple PRs found. Check GitHub before continuing.");
  return pulls[0] ? linkedPR(bot, run, pulls[0]) : null;
}
export async function publish(bot: BugBot, run: BugCase) {
  const api = await github(bot);
  const { branch, base, head, path } = run;
  requireBot(
    path && branch && base && head && run.reviewed === head && (await inspect(bot, run)) === head,
    "Candidate changed. Review again.",
  );
  const existing = await findDraft(bot, run);
  if (existing) return existing;
  requireBot(
    (await git(path, "remote", "get-url", "--push", "origin").then(githubRepo)) === bot.repo,
    "The push destination differs from the reviewed repository.",
  );
  const ref = "refs/heads/" + branch;
  const refs = await git(path, "ls-remote", "origin", ref, "refs/heads/" + bot.base);
  requireBot(
    refs.split("\n").some((r) => r === base + "\trefs/heads/" + bot.base),
    "Base moved. Rebase and review before publishing.",
  );
  const present = refs.split("\n").find((r) => r.endsWith("\t" + ref));
  requireBot(
    !present || present === head + "\t" + ref,
    "Remote branch changed. No push attempted.",
  );
  await checkOwnership(bot, run);
  if (!present) {
    requireBot(
      (await git(path, "remote", "get-url", "--push", "--all", "origin")).split("\n").length === 1,
      "Choose one push destination.",
    );
    await git(
      path,
      "push",
      "--no-follow-tags",
      "--force-with-lease=" + ref + ":",
      "origin",
      head + ":" + ref,
    );
  }
  const pr = await api<Pull>("/pulls", {
    base: bot.base,
    head: branch,
    draft: true,
    title:
      "Fix " +
      (run.issue.number ? "#" + run.issue.number : "reported bug") +
      " · " +
      run.id.slice(0, 8),
    body: [
      "Reviewed commit " + head,
      run.issue.link,
      "Orbit run " + run.id,
      ...run.attempts
        .filter((a) => a.ended && !a.problem)
        .map((a) => a.step + " " + a.sha + " · " + a.checks?.map((c) => c.result).join(", ")),
    ]
      .filter(Boolean)
      .join("\n\n"),
  });
  return linkedPR(bot, run, pr);
}
export async function monitor(bot: BugBot, run: BugCase) {
  const api = await github(bot);
  requireBot(run.pr, "No linked PR.");
  const pr = await api<Pull>("/pulls/" + run.pr.number);
  const head = pr.head.sha;
  const state = pr.merged_at ? "merged" : pr.state;
  if (
    head !== run.reviewed ||
    pr.base.ref !== bot.base ||
    pr.head.ref !== run.branch ||
    pr.head.repo?.full_name.toLowerCase() !== bot.repo.toLowerCase()
  )
    return { ...run.pr, head, state, checks: "Review expired" };
  const suite = await api<{
    check_runs: { status: string; conclusion: string | null }[];
    total_count: number;
  }>("/commits/" + head + "/check-runs?per_page=100");
  const checks = suite.check_runs;
  const latest = await api<Pull>("/pulls/" + run.pr.number);
  if (latest.head.sha !== head || latest.base.ref !== bot.base)
    return { ...run.pr, head: latest.head.sha, state: latest.state, checks: "Review expired" };
  if (checks.length < suite.total_count)
    return {
      ...run.pr,
      head,
      state,
      checks: "Partial results · inspect all " + suite.total_count + " checks on GitHub",
    };
  const passed = checks.filter((c) => c.conclusion === "success").length;
  const failed = checks.filter(
    (c) => c.conclusion && !["success", "skipped", "neutral"].includes(c.conclusion),
  ).length;
  const pending = checks.filter((c) => !c.conclusion).length;
  return {
    ...run.pr,
    head,
    state,
    checks: suite.total_count
      ? passed +
        " passed · " +
        failed +
        " failed · " +
        pending +
        " pending · " +
        suite.total_count +
        " checks"
      : "No checks reported",
  };
}
