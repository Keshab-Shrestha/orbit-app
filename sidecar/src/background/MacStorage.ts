// @effect-diagnostics nodeBuiltinImport:off -- Local storage inspection requires inode metadata and atomic file operations.
import { randomUUID } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { readdir, lstat, realpath, readFile, writeFile, rename } from "node:fs/promises";
import { execute, helper, home, macSnapshot, sampleTime } from "./MacResources.ts";

export async function buildCleanup(enabled?:boolean){
  const path=join(home,"build-cleanup");
  if(enabled!==undefined){
    const tmp=path+"-"+randomUUID();
    await writeFile(tmp,enabled?"on":"off",{flag:"wx",mode:0o600});
    await rename(tmp,path);
  }
  return {enabled:await readFile(path,"utf8").catch(()=>"off")==="on"};
}

type Item = {
  label: string;
  location: string;
  size: number | null;
  growth: number | null;
  kind: "app" | "backup" | "cache" | "logs" | "build" | "temporary";
  age: number;
};
type Rotation = { index: number; ino: string; size: string };
type Report = { items: Item[]; eligible: number; bytes: number; token: string; at: number };
let review: { report: Report; logs: Rotation[] } | undefined;
let scanning: Promise<Report> | undefined;
const logDir = join(home, "userdata/logs");
const list = (root: string) => readdir(root).catch(() => [] as string[]);
const day = 86400000;
async function rotations() {
  const candidates: Rotation[] = [];
  for (const file of await list(logDir)) {
    if (!/^server\.trace\.ndjson\.[1-9]\d?$/.test(file)) continue;
    const path = join(logDir, file);
    const info = await lstat(path, { bigint: true }).catch(() => null);
    if (
      info?.isFile() &&
      info.nlink === 1n &&
      sampleTime() - Number(info.mtimeMs) > 14 * day &&
      (await realpath(path).catch(() => null)) === path
    ) {
      candidates.push({
        index: Number(file.split(".").at(-1)),
        ino: String(info.ino),
        size: String(info.size),
      });
    }
  }
  return candidates.sort((a, b) => a.index - b.index);
}
async function inventory() {
  const items: Item[] = [];
  const root = homedir();
  // Only a Mac that builds Orbit has a source folder. The installer writes its path in this file.
  const source = await readFile("/Applications/.Orbit-local-recovery/versions.json", "utf8")
    .then((raw) => JSON.parse(raw)?.checkout)
    .then((path) => (typeof path === "string" && isAbsolute(path) ? path : null))
    .catch(() => null);
  const baseline = join(home, "resource-storage-v1.json");
  let prior: Record<string, number> = {};
  try {
    prior = JSON.parse(await readFile(baseline, "utf8")) ?? {};
  } catch {}
  const sizes: Record<string, number> = {};
  async function add(kind: Item["kind"], label: string, path: string) {
    const info = await lstat(path).catch(() => null);
    if (!info?.isDirectory() || items.length >= 45 || (await realpath(path).catch(() => null)) !== path)
      return;
    if (kind === "app" && !(await lstat(join(path, "Contents/MacOS/orbit")).catch(() => null))?.isFile())
      return;
    const output = await execute("/usr/bin/du", ["-skx", path], { timeout: 4500, maxBuffer: 65536 }).catch(
      () => null,
    );
    const amount = output ? Number(output.stdout.split(/\s+/)[0]) * 1024 : NaN;
    const size = Number.isFinite(amount) ? amount : null;
    const before = prior[path];
    if (size !== null) sizes[path] = size;
    items.push({
      label,
      location: path,
      size,
      age: Math.max(0, Math.floor((sampleTime() - info.mtimeMs) / day)),
      kind,
      growth: size !== null && typeof before === "number" ? size - before : null,
    });
  }
  for (const dir of ["/Applications", join(root, "Applications"), join(root, "Downloads")]) {
    for (const file of (await list(dir)).filter((f) => /^Orbit(?:[ -].*)?\.app$/i.test(f)).slice(0, 6))
      await add("app", "Application", join(dir, file));
  }
  await add("app", "Rollback copy", "/Applications/.Orbit-local-recovery/Previous.app");
  for (const profile of source ? ["debug", "release"] : [])
    await add(
      "app",
      profile === "debug" ? "Dock / debug copy" : "Release staging copy",
      join(source!, "core/target", profile, "bundle/macos/Orbit.app"),
    );
  await add("logs", "Diagnostic logs", logDir);
  await add("cache", "Provider caches", join(home, "caches"));
  if (source) await add("cache", "Local build cache", join(source, ".orbit-build-cache"));
  for (const disk of source ? macSnapshot().volumes : []) {
    if (disk.root === "/" || disk.changed) continue;
    await add("cache", "External Orbit builds", join(disk.root, "Development/Builds/orbit"));
  }
  const backups = join(home, "backups");
  const entries = (await list(backups)).filter((name) => name.startsWith("before-"));
  await add("backup", entries.length + " release and recovery snapshots", backups);
  const old = await Promise.all(
    entries.slice(0, 100).map(async (n) => await lstat(join(backups, n)).catch(() => null)),
  );
  const archived = old.filter((x) => x?.isDirectory() && sampleTime() - x.mtimeMs > 30 * day).length;
  const category = items.find((x) => x.kind === "backup");
  if (category && archived) category.label += " · " + archived + " older than 30 days";
  for (const dir of new Set(["/private/tmp", await realpath(tmpdir()).catch(() => "")])) {
    if (!dir) continue;
    for (const name of (await list(dir))
      .filter((n) => /^orbit-(?:routing|resources|release|build|stage)\.[A-Za-z0-9]{6,12}$/.test(n))
      .slice(0, 32)) {
      const path = join(dir, name);
      const attrs = await lstat(path).catch(() => null);
      if (!attrs || attrs.uid !== process.getuid!() || sampleTime() - attrs.mtimeMs < day * 7) continue;
      await add("temporary", "Old build workspace", path);
    }
  }
  const staging = source && join(source, "core/target/release/bundle/macos");
  for (const dir of (staging ? await list(staging) : []).filter((n) => /^\.stage-[a-z0-9]+$/i.test(n))) {
    const path = join(staging!, dir);
    const attrs = await lstat(path).catch(() => null);
    if (attrs && sampleTime() - attrs.mtimeMs > day) await add("build", "Earlier staged build", path);
  }
  const tmp = baseline + "." + randomUUID();
  await writeFile(tmp, JSON.stringify(sizes), { mode: 0o600, flag: "wx" })
    .then(() => rename(tmp, baseline))
    .catch(() => {});
  const logs = await rotations();
  const report = {
    items,
    eligible: logs.length,
    bytes: logs.reduce((sum, log) => sum + Number(log.size), 0),
    token: randomUUID(),
    at: sampleTime(),
  };
  review = { report, logs };
  return report;
}
export function scanStorage() {
  if (!scanning)
    scanning = inventory().finally(() => {
      scanning = undefined;
    });
  return scanning;
}
export async function trashReviewed(token: string) {
  if (!review || review.report.token !== token || sampleTime() - review.report.at > 300000 || scanning)
    return null;
  const { logs } = review;
  review = undefined;
  if (!logs.length || JSON.stringify(await rotations()) !== JSON.stringify(logs)) return null;
  let moved = 0;
  for (const file of logs) {
    try {
      await execute(helper, ["trash-log", String(file.index), file.ino, file.size], { timeout: 5000 });
      moved++;
    } catch {
      break;
    }
  }
  return { moved, total: logs.length };
}
