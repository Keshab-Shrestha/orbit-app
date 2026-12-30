// @effect-diagnostics nodeBuiltinImport:off -- The Mac sidecar and local release tool share checkout ownership.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { checkoutInputs } from "./verification.ts";
import { desktopRouting } from "../agents/SpecialistRouting.ts";

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) =>
  (
    await exec("/usr/bin/git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
      cwd,
      timeout: 6500,
      maxBuffer: 4 * 1024 * 1024,
    })
  ).stdout;

function checkout(cwd: string) {
  const real = realpathSync.native(cwd);
  for (let root = real; ; root = dirname(root)) {
    if (existsSync(join(root, ".git"))) return { root, git: true };
    if (dirname(root) === root) return { root: real, git: false };
  }
}

async function changes(root: string) {
  const raw = await git(
    root,
    "status",
    "--porcelain=v1",
    "--no-renames",
    "-z",
    "--untracked-files=all",
  );
  const names = raw.split("\0").filter(Boolean);
  return {
    count: names.length,
    files: names.map((name) => name.slice(3)),
    conflicts: names.filter((s) => /^(?:AA|DD|.U|U.) /.test(s)).length,
  };
}

// A clean committed root is the only safe automatic base. Explicit worktree requests retain their semantics.
export async function isolationBase(cwd: string) {
  if (!desktopRouting) return undefined;
  try {
    const repo = checkout(cwd);
    if (!repo.git || repo.root !== realpathSync.native(cwd)) return undefined;
    const head = (await git(repo.root, "rev-parse", "--verify", "HEAD")).trim();
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head) || (await changes(repo.root)).count)
      return undefined;
    return head;
  } catch {
    return undefined;
  }
}

export const implementationTask = (text: string) =>
  /\b(implement|refactor|patch|rewrite|modify|edit|fix|write|create|update|migrate)\b/i.test(
    text,
  ) &&
  /\b(code|files?|components?|modules?|functions?|tests?|implementation|repo|repository|bug|feature|scripts?|api|backend|frontend)\b|\.[a-z]{1,6}\b/i.test(
    text,
  );

const key = (path: string) => path.normalize("NFC").toLowerCase();
const fileKey = (name: string) => createHash("sha256").update(key(name)).digest("hex");
function inside(root: string, target: string) {
  const name = relative(key(root), key(target));
  return !isAbsolute(name) && name !== ".." && !name.startsWith("../");
}
function transaction<T>(dir: string, op: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(join(dir, "checkout-ownership.sqlite"));
  try {
    db.exec(`PRAGMA busy_timeout=500;
      CREATE TABLE IF NOT EXISTS writers(
        id TEXT PRIMARY KEY, root TEXT NOT NULL, pid INTEGER NOT NULL,
        thread TEXT NOT NULL, run TEXT NOT NULL, started INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS edits(
        root TEXT NOT NULL, path TEXT NOT NULL, thread TEXT NOT NULL, run TEXT NOT NULL,
        updated INTEGER NOT NULL, PRIMARY KEY(root,path));
      BEGIN IMMEDIATE`);
    const result = op(db);
    db.exec("COMMIT");
    return result;
  } finally {
    db.close();
  }
}

const writing = new Map<string, Set<string>>();
const overlaps = (a: string, b: string) => inside(a, b) || inside(b, a);
interface Owner {
  started: number;
  id: string;
  root: string;
  pid: number;
  thread: string;
  run: string;
}
function active(db: DatabaseSync) {
  return (db.prepare("SELECT * FROM writers").all() as unknown as Owner[]).filter((row) => {
    if (row.pid !== process.pid) {
      try {
        process.kill(row.pid, 0);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ESRCH") {
          db.prepare("DELETE FROM writers WHERE id=?").run(row.id);
          return false;
        }
      }
    }
    return true;
  });
}

export async function inspectCheckout(dir: string, cwd: string, verify: boolean) {
  const repo = checkout(cwd);
  const root = realpathSync.native(cwd);
  const snapshot = repo.git ? await checkoutInputs(root, verify) : null;
  const rows = snapshot?.changes ?? [];
  let revision: string | null = null;
  if (snapshot?.revision && repo.root === root) {
    const index = await git(root, "ls-files", "--stage", "-z");
    revision = createHash("sha256")
      .update(snapshot.revision)
      .update(index)
      .update(JSON.stringify(rows))
      .digest("hex");
  }
  const { writers, edits } = transaction(dir, (db) => {
    const owners = active(db).filter((r) => overlaps(r.root, root));
    const latest = new Map(
      db
        .prepare("SELECT * FROM edits WHERE root=? AND updated>(unixepoch()-2592000)*1000")
        .all(repo.root)
        .map((row) => [String(row.path), row]),
    );
    return {
      writers: owners.map((r) => ({ thread: r.thread, started: r.started })),
      edits: rows.flatMap(({ path }) => {
        const hash = fileKey(relative(repo.root, resolve(root, path)));
        const prior = latest.get(hash);
        const live = owners.find((r) => r.root === repo.root && writing.get(r.id)?.has(hash));
        if (!live && !prior) return [];
        return [
          {
            path,
            thread: live?.thread ?? String(prior?.thread),
            active: !!live,
            previous: live && prior && live.thread !== prior.thread ? String(prior.thread) : null,
          },
        ];
      }),
    };
  });
  return {
    writers,
    edits,
    revision,
    inputs: snapshot?.revision ?? null,
    head: snapshot?.head ?? null,
    branch: snapshot?.branch ?? null,
    clean: !!snapshot && !rows.length,
    changes: rows.map((r) => r.path),
    conflicts: rows.filter((r) => /^(AA|DD|.U|U.)$/.test(r.state)).length,
  };
}

/**
 * The chats that delegated this one, nearest first. A helper shares the folder with them: a manager
 * that waits for its helper would otherwise hold the folder that the helper needs.
 */
export const managersOf = (sql: SqlClient.SqlClient, thread: string) =>
  sql<{ id: string }>`
    WITH RECURSIVE line(id, depth) AS (
      SELECT ${thread}, 0
      UNION
      SELECT json_extract(t.payload_json, '$.lineage.parentThreadId'), line.depth + 1
      FROM line JOIN orchestration_v2_projection_threads t ON t.thread_id = line.id
      WHERE json_extract(t.payload_json, '$.lineage.relationshipToParent') = 'subagent'
        AND json_extract(t.payload_json, '$.lineage.parentThreadId') IS NOT NULL
        AND line.depth < 16)
    SELECT id FROM line WHERE depth > 0 ORDER BY depth`.pipe(
    Effect.map((rows) => rows.map((row) => row.id)),
  );

/** The chats that hold each folder now. A folder that cannot be read has none. */
export function checkoutHolders(dir: string, folders: readonly string[]): string[][] {
  return transaction(dir, (db) => {
    const owners = active(db);
    return folders.map((cwd) => {
      try {
        const { root } = checkout(cwd);
        return owners.filter((other) => overlaps(other.root, root)).map((other) => other.thread);
      } catch {
        return [];
      }
    });
  });
}

// Claims cover the full checkout because arbitrary shell commands need not declare outputs.
export class CheckoutOwner {
  private readonly id = randomUUID();
  private root = "";
  private cwd = "";
  private claimed = false;
  private attached = false;
  private readonly files = new Set<string>();

  private readonly dir: string;
  private readonly thread: string;
  private readonly run: string;
  private readonly managers: readonly string[];
  constructor(dir: string, thread: string, run: string, managers: readonly string[] = []) {
    this.managers = managers;
    this.dir = dir;
    this.thread = thread;
    this.run = run;
  }

  reserve(cwd: string) {
    this.cwd = realpathSync.native(cwd);
    const repo = checkout(this.cwd);
    this.root = repo.root;
    const occupied = transaction(this.dir, (db) => {
      const blocker = active(db).find(
        (other) => overlaps(other.root, this.root) && !this.managers.includes(other.thread),
      );
      if (blocker) return true;
      db.prepare("INSERT INTO writers VALUES(?,?,?,?,?,unixepoch()*1000)").run(
        this.id,
        this.root,
        process.pid,
        this.thread,
        this.run,
      );
      return false;
    });
    this.claimed = !occupied;
    if (this.claimed) writing.set(this.id, this.files);
    return occupied ? "busy" : repo.git ? "git" : "folder";
  }

  async context(waited: boolean, isolated: boolean) {
    const notes: string[] = [];
    if (waited)
      notes.push(
        "Another turn owned this checkout. Re-read affected files and recheck any previous results before editing.",
      );
    if (isolated)
      notes.push(
        "This is a separate checkout. Uncommitted parent edits are absent. Report any changed paths and the commit for integration before release.",
      );
    try {
      const { count, conflicts, files } = await changes(this.root);
      if (count) {
        const prior = transaction(this.dir, (db) => {
          const paths = new Set(files.map(fileKey));
          const previous = db
            .prepare(
              "SELECT path FROM edits WHERE root=? AND thread<>? AND updated>(unixepoch()-2592000)*1000",
            )
            .all(this.root, this.thread);
          return previous.filter((r) => paths.has(String(r.path))).length;
        });
        if (prior)
          notes.push(
            prior +
              " changed paths were last edited by another Orbit chat. Reconcile their edits, do not overwrite them.",
          );
      }
      if (count)
        notes.push(
          count +
            " pre-existing Git change entries. Inspect the current diff before editing. Preserve unrelated changes.",
        );
      if (conflicts)
        notes.push("Unresolved Git conflicts. Do not build or release before reconciling them.");
      const linked =
        (await git(this.root, "worktree", "list", "--porcelain", "-z"))
          .split("\0")
          .filter((row) => row.startsWith("worktree ")).length - 1;
      if (linked > 0)
        notes.push(
          linked +
            " linked checkout(s). Check intended contributions before reporting integration or releasing. Never merge unrelated work automatically.",
        );
    } catch {
      notes.push("Git state could not be confirmed. Inspect changes before editing or building.");
    }
    return notes.length ? "Workspace status: " + notes.join(" ") : "";
  }

  attach() {
    this.attached = true;
  }

  changed(paths: readonly string[]) {
    if (!this.claimed) return;
    for (const name of paths) {
      const path = resolve(this.cwd, name);
      if (inside(this.root, path)) this.files.add(fileKey(relative(this.root, path)));
    }
  }

  finish(startup = false) {
    return Effect.try({
      try: () => this.release(startup),
      catch: () => "release failed" as const,
    }).pipe(
      Effect.retry({ times: 2 }),
      Effect.catchCause(() =>
        Effect.logError(
          "Could not release checkout ownership. Restart Orbit before editing this folder.",
        ),
      ),
    );
  }

  private release(startup: boolean) {
    if (!this.claimed || (startup && this.attached)) return;
    transaction(this.dir, (db) => {
      if (this.files.size) {
        const insert = db.prepare("INSERT OR REPLACE INTO edits VALUES(?,?,?,?,unixepoch()*1000)");
        for (const path of this.files) insert.run(this.root, path, this.thread, this.run);
        db.exec("DELETE FROM edits WHERE updated < (unixepoch()-2592000)*1000");
      }
      db.prepare("DELETE FROM writers WHERE id=?").run(this.id);
    });
    writing.delete(this.id);
    this.claimed = false;
  }
}
