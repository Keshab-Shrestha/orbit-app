// @effect-diagnostics nodeBuiltinImport:off -- Local checkout metadata, no file contents.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { toolOutputIndicatesFailure } from "@orbit/shared/toolOutput";
import { isCheckCommand, runEvidence } from "@orbit/shared/runEvidence";
import type { OrchestrationV2TurnItem } from "@orbit/contracts";
import { gitPath } from "../desktopHost.ts";
import { desktopRouting } from "../agents/SpecialistRouting.ts";

const execute = promisify(execFile);
const limit = 30000;

async function fileList(cwd: string, includeChanges: boolean) {
  const git = async (...args: string[]) =>
    (
      await execute(
        gitPath(),
        [
          "--no-optional-locks",
          "-c",
          "core.fsmonitor=false",
          "-c",
          "core.untrackedCache=false",
          ...args,
        ],
        { cwd, windowsHide: true, timeout: 5000, maxBuffer: 6 * 1024 * 1024 },
      )
    ).stdout;
  const repository = await git("rev-parse", "--is-inside-work-tree").catch(() => null);
  if (repository?.trim() === "true") {
    const [head, branch, files, status, prefix] = await Promise.all([
      git("rev-parse", "--verify", "HEAD").catch(() => git("symbolic-ref", "HEAD")),
      git("symbolic-ref", "--quiet", "HEAD").catch(() => "detached"),
      git("ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "."),
      includeChanges
        ? git(
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--ignore-submodules=all",
            "--untracked-files=all",
            "--",
            ".",
          )
        : "",
      includeChanges ? git("rev-parse", "--show-prefix") : "",
    ]);
    const base = prefix.replace(/\n$/, "");
    const changes = status
      .split("\0")
      .flatMap((s) =>
        s.length > 3 && s.slice(3).startsWith(base)
          ? [{ path: s.slice(3 + base.length), state: s.slice(0, 2) }]
          : [],
      );
    return {
      head: head.trim(),
      branch: branch.trim().replace(/^refs\/heads\//, ""),
      paths: files.split("\0").filter(Boolean).sort(),
      changes,
    };
  }
  const paths: string[] = [];
  const directories = [""];
  for (const dir of directories) {
    for (const entry of await readdir(join(cwd, dir), { withFileTypes: true })) {
      if (entry.name === ".git") return null;
      const name = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (
          !["node_modules", "target", "dist", "build", "__pycache__", ".venv", "coverage"].includes(
            entry.name,
          )
        )
          directories.push(name);
      } else paths.push(name);
      if (directories.length + paths.length > limit) return null;
    }
  }
  return { head: "", branch: "", paths: paths.sort(), changes: [] };
}

export async function inputRevision(root: string) {
  return (await checkoutInputs(root, true, false))?.revision ?? null;
}

export async function checkoutInputs(root: string, verify: boolean, includeChanges = true) {
  try {
    const cwd = await realpath(root);
    const { dev, ino, birthtimeNs } = await lstat(cwd, { bigint: true });
    const files = await fileList(cwd, includeChanges);
    if (!files) return null;
    const stamp = createHash("sha256")
      .update(JSON.stringify([cwd, String(ino), String(birthtimeNs)]))
      .digest("hex");
    const state = { ...files, cwd, stamp, revision: null as string | null };
    if (!verify || files.paths.length > limit) return state;
    const hash = createHash("sha256").update(
      JSON.stringify([
        cwd,
        String(dev),
        String(ino),
        String(birthtimeNs),
        files.head,
        files.branch,
      ]),
    );
    for (let i = 0; i < files.paths.length; i += 48) {
      const keys = await Promise.all(
        files.paths.slice(i, i + 48).map(async (name) => {
          if (isAbsolute(name) || name.split("/").includes("..") || name.includes("\uFFFD"))
            return null;
          const meta = await lstat(join(cwd, name), { bigint: true }).catch(
            (error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT") return undefined;
              throw error;
            },
          );
          if (!meta) return JSON.stringify([name, null]);
          if (!meta.isFile()) return null;
          return JSON.stringify([
            name,
            String(meta.ino),
            String(meta.size),
            String(meta.mtimeNs),
            String(meta.ctimeNs),
            String(meta.mode),
          ]);
        }),
      );
      for (const key of keys) {
        if (key === null) return state;
        hash.update(key);
      }
    }
    return { ...state, revision: hash.digest("hex") };
  } catch {
    return null;
  }
}

type Command = Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;

export function observeChecks(root: string | null | undefined) {
  const seen = new Map<
    string,
    { command: string; input: string | null; result: string | null; finished: boolean }
  >();
  return async (item: Command): Promise<Command> => {
    const { verification: _untrusted, ...base } = item;
    if (!desktopRouting || !isCheckCommand(item.input)) return base;
    const terminal = item.status === "completed" || item.status === "failed";
    const previous = seen.get(item.id);
    const proof = previous ?? {
      command: item.input,
      input: !terminal && root ? await inputRevision(root) : null,
      result: null,
      finished: false,
    };
    if (proof.command !== item.input) proof.input = null;
    if (terminal && !proof.finished) {
      proof.result = root ? await inputRevision(root) : null;
      proof.finished = true;
    }
    seen.set(item.id, proof);
    const failed =
      terminal &&
      item.exitCode === undefined &&
      !!item.output &&
      toolOutputIndicatesFailure(item.output.slice(0, 32768));
    return {
      ...base,
      ...(failed ? { outputIndicatesFailure: true } : {}),
      verification: { input: proof.input, result: proof.result },
    };
  };
}

export async function verificationFor(
  root: string | null,
  items: readonly OrchestrationV2TurnItem[],
  required: readonly string[],
) {
  const recorded = items.some((i) => i.type === "command_execution" && i.verification);
  const entries = items.map((item, position) => ({ item, position }));
  return runEvidence("done", entries, {
    required,
    ...(desktopRouting && (recorded || required.length)
      ? { currentRevision: root ? await inputRevision(root) : null }
      : {}),
  })!;
}
