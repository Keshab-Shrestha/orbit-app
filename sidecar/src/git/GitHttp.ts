// The Git page: the owner runs git in the folder of a project. There is no AI and no shell.
import { AuthEnvironmentMaintainScope, AuthOrchestrationOperateScope } from "@orbit/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { desktopHost } from "../desktopHost.ts";
import { authenticateRawRouteWithScope } from "../http.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { projects } from "../workflows/BotStore.ts";
import { checkGit, cleanOutput, GIT_ARGS_MAX, githubPage, readCounts, readStatus } from "./GitCommand.ts";

const FILES_MAX = 400;
const COMMITS = 40;
const COMMITS_MAX = 1000;
/** A new folder can hold many files. The page shows the first ones. */
const NEW_FILES_MAX = 20;
/** No color, no outside program, and the usual names before each path. */
const PATCH = ["--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/"];
const OUTPUT_MAX = 200_000;
/** A push can run hooks and a slow upload. */
const RUN_MS = 170_000;
const Request = Schema.Struct({
  action: Schema.Literals(["state", "run", "overview", "file", "commit"]),
  /** An overview reads every project, so it has no project. */
  project: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  /** One file, from the top of the repository. */
  path: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000))),
  staged: Schema.optional(Schema.Boolean),
  commit: Schema.optional(Schema.String.check(Schema.isPattern(/^[0-9a-f]{4,64}$/))),
  /** How many commits the list shows. */
  commits: Schema.optional(Schema.Int),
  args: Schema.optional(Schema.Array(Schema.String.check(Schema.isMaxLength(5000))).check(Schema.isMaxLength(GIT_ARGS_MAX))),
  /** The owner confirmed a command that can lose work. */
  confirmed: Schema.optional(Schema.Boolean),
});

// Nobody can answer a question here, so git fails at once instead of waiting. An editor keeps the message that git proposes.
const QUIET = {
  GCM_INTERACTIVE: "never", GIT_ASKPASS: "", GIT_TERMINAL_PROMPT: "0", SSH_ASKPASS: "", SSH_ASKPASS_REQUIRE: "never",
  GIT_EDITOR: "true", GIT_SEQUENCE_EDITOR: "true", GIT_PAGER: "cat", GIT_MERGE_AUTOEDIT: "no",
};
const reply = (value: unknown, status = 200) => HttpServerResponse.jsonUnsafe(value, { status, headers: { "Cache-Control": "no-store" } });
const rowsOf = (text: string) => text.split("\n").filter(Boolean).map((row) => row.split("\0"));

export const gitHttpRoute = HttpRouter.add("POST", "/api/rag/git", Effect.gen(function* () {
  yield* authenticateRawRouteWithScope(AuthEnvironmentMaintainScope, true, AuthOrchestrationOperateScope);
  if (!desktopHost) return HttpServerResponse.empty({ status: 404 });
  const input = yield* HttpServerRequest.schemaBodyJson(Request);
  const sql = yield* SqlClient.SqlClient;
  const vcs = yield* VcsProcess.VcsProcess;
  const all = yield* projects(sql);
  // A look must not hold the lock that a commit needs.
  const lookIn = (root: string, args: readonly string[]) =>
    vcs.run({ operation: "GitHttp.look", command: "git", args, cwd: root, env: { ...QUIET, GIT_OPTIONAL_LOCKS: "0" }, allowNonZeroExit: true, timeoutMs: 15_000, maxOutputBytes: OUTPUT_MAX, appendTruncationMarker: false });

  if (input.action === "overview") {
    const rows = yield* Effect.forEach(all, (row) => lookIn(row.root, ["status", "--porcelain=v2", "--branch", "-z", "--", "."]).pipe(
      Effect.map((status) => {
        if (status.exitCode !== 0) return { id: row.id, repo: false };
        const { branch, ahead, behind, files } = readStatus(status.stdout);
        return { id: row.id, repo: true, branch, ahead, behind, changed: files.length };
      }),
      // A folder that is gone must not hide the other projects.
      Effect.orElseSucceed(() => ({ id: row.id, repo: false })),
    ), { concurrency: 4 });
    return reply({ projects: rows });
  }

  const project = all.find((row) => row.id === input.project);
  if (!project) return reply({ error: "This project is not available. Refresh the page." }, 400);

  const git = (args: readonly string[], env: NodeJS.ProcessEnv = {}, timeoutMs = 15_000) =>
    vcs.run({ operation: "GitHttp.run", command: "git", args, cwd: project.root, env: { ...QUIET, ...env }, allowNonZeroExit: true, timeoutMs, maxOutputBytes: OUTPUT_MAX, appendTruncationMarker: true });
  const failed = (error: { readonly _tag: string }) =>
    reply({ error: error._tag === "VcsProcessTimeoutError" ? "Git took too long, so Orbit stopped it. Check the state of the project before you try again." : "Git could not start in this folder. Check that the folder still exists." }, 400);

  if (input.action === "run") {
    const args = input.args ?? [];
    const check = checkGit(args);
    if (check && "refuse" in check) return reply({ error: check.refuse }, 400);
    if (check && input.confirmed !== true) return reply({ confirm: check.confirm });
    return yield* git(args, {}, RUN_MS).pipe(
      Effect.map((done) => reply({ code: done.exitCode, output: [done.stdout, done.stderr].map(cleanOutput).filter(Boolean).join("\n") })),
      Effect.catch((error) => Effect.succeed(failed(error))),
    );
  }

  const look = (args: readonly string[]) => lookIn(project.root, args);

  if (input.action === "file") {
    const path = input.path;
    if (!path) return reply({ error: "Choose a file first." }, 400);
    return yield* Effect.gen(function* () {
      const exact = `:(top,literal)${path}`;
      const known = yield* look(["diff", ...PATCH, ...(input.staged ? ["--cached"] : []), "--", exact]);
      if (known.exitCode !== 0) return reply({ error: cleanOutput(known.stderr).slice(0, 400) || "Git cannot read this file." }, 400);
      // A conflict has two parents and a format of its own. Compared with the last commit, it is a normal patch with both versions in it.
      if (!input.staged && /^(diff --(cc|combined) |\* Unmerged path )/.test(known.stdout)) {
        const both = yield* look(["diff", ...PATCH, "HEAD", "--", exact]);
        if (both.exitCode === 0) return reply({ patch: both.stdout, cut: both.stdoutTruncated });
      }
      if (known.stdout || input.staged) return reply({ patch: known.stdout, cut: known.stdoutTruncated });
      // Git has no old version of a new file, so each one is compared with nothing. Only files that git itself lists are read.
      const fresh = (yield* look(["ls-files", "--others", "--exclude-standard", "--full-name", "-z", "--", exact])).stdout.split("\0").filter(Boolean);
      const top = (yield* look(["rev-parse", "--show-toplevel"])).stdout.replace(/\n$/, "");
      const patches = yield* Effect.forEach(fresh.slice(0, NEW_FILES_MAX), (name) => lookIn(top, ["diff", ...PATCH, "--no-index", "--", process.platform === "win32" ? "NUL" : "/dev/null", name]), { concurrency: 4 });
      return reply({ patch: patches.map((row) => row.stdout).join(""), cut: fresh.length > NEW_FILES_MAX || patches.some((row) => row.stdoutTruncated) });
    }).pipe(Effect.catch((error) => Effect.succeed(failed(error))));
  }

  if (input.action === "commit") {
    const id = input.commit;
    if (!id) return reply({ error: "Choose a commit first." }, 400);
    return yield* Effect.gen(function* () {
      const [about, patch] = yield* Effect.all([
        look(["show", "-s", "--format=%H%x00%an%x00%aI%x00%P%x00%B", id]),
        // A merge shows what it brought in.
        look(["show", ...PATCH, "--format=", "--first-parent", "-m", id, "--", "."]),
      ], { concurrency: 2 });
      if (about.exitCode !== 0 || patch.exitCode !== 0) return reply({ error: "Git cannot find this commit." }, 400);
      const [full = "", by = "", at = "", parents = "", message = ""] = about.stdout.split("\0");
      const [title = "", ...rest] = message.trim().split("\n");
      return reply({ id: full, by, at, parents: parents.split(" ").filter(Boolean).length, title, text: rest.join("\n").trim(), patch: patch.stdout, cut: patch.stdoutTruncated });
    }).pipe(Effect.catch((error) => Effect.succeed(failed(error))));
  }

  const limit = Math.min(COMMITS_MAX, Math.max(COMMITS, input.commits ?? COMMITS));
  return yield* Effect.gen(function* () {
    const top = yield* look(["rev-parse", "--show-prefix"]);
    if (top.exitCode !== 0) {
      const plain = /not a git repository/i.test(top.stderr);
      return reply(plain ? { repo: false } : { error: cleanOutput(top.stderr).slice(0, 400) || "Git cannot read this folder." }, plain ? 200 : 400);
    }
    const inside = cleanOutput(top.stdout).trim();
    const [status, branches, commits, stashes, remotes, merge, rebase, pick, work, staged, origin, waiting] = yield* Effect.all([
      look(["status", "--porcelain=v2", "--branch", "-z", "--", "."]),
      look(["for-each-ref", "refs/heads", "--sort=-committerdate", "--count=100", "--format=%(refname:short)"]),
      // With a path, git leaves out merges and commits that it finds not important. So only a folder inside a repository gets one.
      look(["log", "-" + (limit + 1), "--format=%h%x00%s%x00%an%x00%cr", ...(inside ? ["--", "."] : [])]),
      look(["stash", "list", "--format=%gd%x00%gs"]),
      look(["remote"]),
      look(["rev-parse", "-q", "--verify", "MERGE_HEAD"]),
      look(["rev-parse", "-q", "--verify", "REBASE_HEAD"]),
      look(["rev-parse", "-q", "--verify", "CHERRY_PICK_HEAD"]),
      look(["diff", "--numstat", "-z", "--no-ext-diff", "--no-textconv", "--", "."]),
      look(["diff", "--cached", "--numstat", "-z", "--no-ext-diff", "--no-textconv", "--", "."]),
      look(["remote", "get-url", "origin"]),
      look(["log", "-" + COMMITS_MAX, "--format=%h", "@{upstream}..HEAD"]),
    ], { concurrency: 3 });
    if (status.exitCode !== 0) return reply({ error: cleanOutput(status.stderr).slice(0, 400) || "Git cannot read this folder." }, 400);
    const now = readStatus(status.stdout);
    const workCounts = readCounts(work.stdout);
    const stagedCounts = readCounts(staged.stdout);
    const log = rowsOf(commits.stdout);
    /** A pull mixes commits of others into the list, so the position of a commit does not tell if it is on the remote. */
    const unsent = new Set(waiting.exitCode === 0 ? waiting.stdout.split("\n").filter(Boolean) : []);
    return reply({
      repo: true, ...now, files: now.files.slice(0, FILES_MAX).map((file) => ({ ...file, workLines: workCounts.get(file.path), stagedLines: stagedCounts.get(file.path) })), changed: now.files.length,
      /** What git started and did not finish. A rebase also picks commits, so it comes first. */
      doing: rebase.exitCode === 0 ? "rebase" : merge.exitCode === 0 ? "merge" : pick.exitCode === 0 ? "cherry-pick" : "",
      /** The project is a folder inside a larger repository. */
      inside,
      branches: branches.stdout.split("\n").filter(Boolean),
      commits: log.slice(0, limit).map(([id = "", title = "", by = "", when = ""]) => ({ id, title, by, when, unsent: unsent.has(id) })),
      more: log.length > limit,
      github: origin.exitCode === 0 ? githubPage(origin.stdout) : "",
      stashes: rowsOf(stashes.stdout).map(([id = "", title = ""]) => ({ id, title })),
      remotes: remotes.stdout.split("\n").filter(Boolean),
    });
  }).pipe(Effect.catch((error) => Effect.succeed(failed(error))));
}));
