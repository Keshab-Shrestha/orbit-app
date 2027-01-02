// @effect-diagnostics nodeBuiltinImport:off -- Compare saved workspace identities without retaining documents.
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, opendir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { gitPath } from "../desktopHost.ts";
import { workspaceHold } from "../background/MacResources.ts";

export async function projectInstructions(root: string) {
  try {
    const handle = await open(
      join(root, "AGENTS.md"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const meta = await handle.stat();
      if (!meta.isFile() || meta.size > 131072) return null;
      const data = Buffer.alloc(131073);
      let size = 0;
      while (size < data.length) {
        const { bytesRead } = await handle.read(data, size, data.length - size, size);
        if (!bytesRead) break;
        size += bytesRead;
      }
      return size < data.length ? data.toString("utf8", 0, size) : null;
    } finally {
      await handle.close();
    }
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? "" : null;
  }
}

export async function workspaceStamp(root: string) {
  try {
    const path = await realpath(root);
    const info = await stat(path, { bigint: true });
    if (info.isDirectory())
      return createHash("sha256")
        .update(JSON.stringify([path, String(info.ino), String(info.birthtimeNs)]))
        .digest("hex");
  } catch {}
  return undefined;
}

const excluded =
  /^(?:\.|node_modules$|dist$|build$|out$|target$|vendor$|coverage$|__pycache__$|venv$|secrets?(?:\.|$)|credentials?(?:\.|$)|id_(?:rsa|ed25519)|.*\.(?:key|pem|p12|pfx|env|keystore)$)/i;
export function permitted(path: string) {
  return (
    path.length <= 400 &&
    !/[\x00-\x1f\\]/.test(path) &&
    path.split("/").every((s) => !!s && !excluded.test(s))
  );
}
const readable =
  /\.(?:[cm]?[jt]sx?|vue|svelte|css|scss|html|rs|swift|go|py|java|kt|rb|c|h|cpp|hpp|mdx?|txt|rst|csv|tsv|json|ya?ml|toml|xml|sh|sql)$/i;
export type Entry = {
  key: string;
  digest: string;
  refs: { path: string; line: number; inferred: boolean }[];
  checks: string[];
  symbols?: string[];
  partial: boolean;
};
export type ProjectFiles = {
  stamp: string;
  entries: Map<string, Entry>;
  folders: Set<string>;
  partial: boolean;
  unavailable?: string;
};
export type Focus = {
  seeds: readonly string[];
  names: ReadonlySet<string>;
  related: (path: string, entry: Entry, names: ReadonlySet<string>) => string[];
};
const slices = new Map<string, Map<string, Entry>>();
const cache = new Map<string, ProjectFiles>();
const pending = new Map<string, Promise<ProjectFiles>>();
const unavailable = (reason: string): ProjectFiles => ({
  stamp: "",
  entries: new Map(),
  folders: new Set(),
  partial: true,
  unavailable: reason,
});
const maxFiles = 6000;
function tracked(root: string) {
  return new Promise<string[] | null>((done) =>
    execFile(
      gitPath(),
      [
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.untrackedCache=false",
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "-z",
        "--",
        ".",
      ],
      {
        cwd: root,
        windowsHide: true,
        timeout: 4000,
        maxBuffer: 2 * 1024 * 1024,
        encoding: "utf8",
        env: { ...process.env, LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0" },
      },
      (error, out, err) => {
        if (error) done(err?.includes("not a git repository") ? null : []);
        else done(out.split("\0").filter(Boolean));
      },
    ),
  );
}
async function scan(
  folder: string,
  parse: (name: string, body: string) => Pick<Entry, "checks" | "refs" | "partial" | "symbols">,
  focus?: Focus,
): Promise<ProjectFiles> {
  const hold = await workspaceHold(folder, false);
  if (hold) return unavailable(hold);
  const root = await realpath(folder);
  if (
    !isAbsolute(folder) ||
    root === homedir() ||
    dirname(root) === root ||
    root === "/Users" ||
    root === "/home" ||
    root === "/Volumes" ||
    /^\/Volumes\/[^/]+$/.test(root)
  )
    return unavailable("Select a project folder inside this volume.");
  const stamp = await workspaceStamp(root);
  if (!stamp)
    return unavailable("Project folder unavailable. Reconnect the drive or check access.");
  const before = cache.get(stamp);
  const slice = focus ? (slices.get(stamp) ?? new Map<string, Entry>()) : undefined;
  const map: ProjectFiles = { stamp, entries: new Map(), folders: new Set(), partial: false };
  let budget = (focus ? 2 : 32) * 1024 * 1024,
    visited = 0;
  const visit = async (name: string) => {
    if (!permitted(name)) return;
    const path = join(root, name);
    try {
      const info = await lstat(path, { bigint: true });
      if (
        !info.isFile() ||
        info.nlink !== 1n ||
        (await realpath(path)).normalize("NFC") !== path.normalize("NFC")
      ) {
        map.partial = true;
        return;
      }
      const segments = name.split("/");
      for (let i = 1; i < segments.length; i++) map.folders.add(segments.slice(0, i).join("/"));
      const key = [info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size].join("/");
      const saved = slice?.get(name) ?? before?.entries.get(name);
      if (saved?.key === key) {
        map.entries.set(name, saved);
        return;
      }
      const size = Number(info.size);
      if (size > 512 * 1024 || size > budget || !readable.test(name)) {
        map.entries.set(name, {
          key,
          digest: "metadata:" + createHash("sha256").update(key).digest("hex"),
          refs: [],
          checks: [],
          partial: true,
        });
        return;
      }
      budget -= size;
      const file = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const current = await file.stat({ bigint: true });
        if (
          current.dev !== info.dev ||
          current.ino !== info.ino ||
          current.ctimeNs !== info.ctimeNs ||
          current.nlink !== 1n
        ) {
          map.partial = true;
          return;
        }
        const data = Buffer.alloc(size);
        if (
          (await file.read(data, 0, size, 0)).bytesRead !== size ||
          (await file.stat({ bigint: true })).ctimeNs !== info.ctimeNs
        ) {
          map.partial = true;
          return;
        }
        const parsed = data.includes(0)
          ? { refs: [], checks: [], partial: true }
          : parse(name, data.toString("utf8"));
        map.entries.set(name, {
          key,
          digest: createHash("sha256").update(data).digest("hex"),
          ...parsed,
        });
      } finally {
        await file.close();
      }
    } catch {
      map.partial = true;
    }
  };
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 15) {
      map.partial = true;
      return;
    }
    const path = join(root, dir);
    if ((await realpath(path)).normalize("NFC") !== path.normalize("NFC")) {
      map.partial = true;
      return;
    }
    for await (const ent of await opendir(path)) {
      if (++visited > maxFiles * 2 || map.entries.size >= maxFiles) {
        map.partial = true;
        break;
      }
      const name = dir ? dir + "/" + ent.name : ent.name;
      if (!permitted(name)) continue;
      if (ent.isDirectory()) {
        if (
          await lstat(join(root, name, ".git")).then(
            () => true,
            () => false,
          )
        ) {
          map.partial = true;
          continue;
        }
        map.folders.add(name);
        try {
          await walk(name, depth + 1);
        } catch {
          map.partial = true;
        }
      } else if (ent.isFile()) await visit(name);
    }
  };
  if (focus && slice) {
    const seen = new Set<string>();
    let paths = [...focus.seeds];
    for (let depth = 0; depth < 4 && paths.length && seen.size < 48; depth++) {
      const batch = [...new Set(paths)]
        .filter((p) => focus.names.has(p) && permitted(p) && !seen.has(p))
        .slice(0, 48 - seen.size);
      await Promise.all(batch.map(visit));
      paths = [];
      for (const name of batch) {
        seen.add(name);
        const entry = map.entries.get(name);
        if (!entry) continue;
        slice.delete(name);
        if (!entry.digest.startsWith("metadata:")) slice.set(name, entry);
        for (const ref of focus.related(name, entry, focus.names))
          if (!seen.has(ref)) paths.push(ref);
      }
    }
    if (paths.length || focus.seeds.some((p) => !map.entries.has(p))) map.partial = true;
    if (stamp !== (await workspaceStamp(folder))) return unavailable("Project checkout changed.");
    while (slice.size > 512) slice.delete(slice.keys().next().value!);
    slices.delete(stamp);
    slices.set(stamp, slice);
    if (slices.size > 6) slices.delete(slices.keys().next().value!);
    return map;
  }
  const names = await tracked(root);
  if (names === null) await walk("", 0);
  else {
    const visible = names.filter(permitted);
    if (!names.length || visible.length > maxFiles) map.partial = true;
    const selected = visible.slice(0, maxFiles);
    for (let i = 0; i < selected.length; i += 12)
      await Promise.all(selected.slice(i, i + 12).map(visit));
  }
  if (stamp !== (await workspaceStamp(folder)))
    return unavailable("Project changed while mapping. Refresh the original folder.");
  if (
    before &&
    map.partial === before.partial &&
    map.entries.size === before.entries.size &&
    map.folders.size === before.folders.size &&
    [...map.folders].every((path) => before.folders.has(path)) &&
    [...map.entries].every(([path, entry]) => before.entries.get(path) === entry)
  )
    return before;
  cache.delete(stamp);
  cache.set(stamp, map);
  if (cache.size > 4) cache.delete(cache.keys().next().value!);
  return map;
}
export function projectFiles(folder: string, parse: Parameters<typeof scan>[1], focus?: Focus) {
  if (focus)
    return scan(folder, parse, focus).catch(() => unavailable("Project inputs unavailable."));
  const key = resolve(folder);
  const existing = pending.get(key);
  if (existing) return existing;
  const job = scan(folder, parse)
    .catch(() => unavailable("Project unavailable. Reconnect the drive or restore folder access."))
    .finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}
