// @effect-diagnostics nodeBuiltinImport:off -- Mac helper process, disk identity and atomic volume receipts.
import * as DateTime from "effect/DateTime";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cpus, totalmem } from "node:os";
import { access, realpath, stat } from "node:fs/promises";
import { constants, readFileSync, writeFileSync, renameSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join, dirname, resolve } from "node:path";

export const macResources =
  process.platform === "darwin" && process.env.ORBIT_MODE === "desktop" && !!process.env.ORBIT_HOME;
export const home = process.env.ORBIT_HOME ?? "";
export const helper = resolve(dirname(process.execPath), "../MacOS/orbit-resources");
export const execute = promisify(execFile);
export const sampleTime = () => DateTime.toEpochMillis(DateTime.nowUnsafe());
const GiB = 1024 ** 3;
type Volume = {
  root: string;
  uuid?: string;
  free?: number;
  total?: number;
  readOnly: boolean;
  device: number;
};
type Reading = { pressure?: number; swap?: number; thermal: string; lowPower: boolean; volumes: Volume[] };
type Level = "normal" | "moderate" | "high" | "critical";
let current: Reading | undefined;
let sampled = 0,
  attempted = 0,
  priorCpu: ReturnType<typeof cpuTime> | undefined;
let pending: Promise<void> | undefined;
let percent: number | null = null,
  available: number | null = null,
  delta: number | null = null;
let level: Level = "normal",
  limit = 4,
  calm = 0,
  highCpu = 0;
let interactive = false;
const labels = new Map<string, { reason: string; at: number }>();
const deferred = new Map<string, number>();
const diskWaits = new Map<string, { reason: string; at: number }>();
const delays = new Map<string, number>();
function cpuTime() {
  return cpus().reduce(
    (a, c) => ({
      idle: a.idle + c.times.idle,
      total: a.total + Object.values(c.times).reduce((x, y) => x + y, 0),
    }),
    { idle: 0, total: 0 },
  );
}
export function pressureBudget(
  next: Reading,
  ratio: number,
  delta: number | null,
  highCpu: number,
  limit: number,
  calm: number,
) {
  const rising = (delta ?? 0) > GiB / 8;
  const critical = next.pressure === 4 || next.thermal === "critical" || (ratio < 0.035 && rising);
  const high = next.pressure === 2 || next.thermal === "serious" || highCpu >= 3 || (ratio < 0.09 && rising);
  const moderate =
    next.volumes.some((v) => v.root === "/" && v.free != null && v.free < 3 * GiB) ||
    next.lowPower ||
    next.thermal === "fair" ||
    highCpu >= 2 ||
    ratio < 0.13 ||
    rising;
  const level: Level = critical ? "critical" : high ? "high" : moderate ? "moderate" : "normal";
  const target = critical ? 0 : high ? 2 : moderate ? 3 : 4;
  if (target <= limit) {
    limit = target;
    calm = 0;
  } else if (++calm >= 2) {
    limit++;
    calm = 0;
  }
  return { level, limit, calm };
}
function update(next: Reading, vm: string) {
  const now = sampleTime();
  const cpu = cpuTime();
  const consecutive = now >= sampled && now - sampled < 60000;
  if (!consecutive) calm = 0;
  percent =
    priorCpu && consecutive && cpu.total > priorCpu.total
      ? Math.max(
          0,
          Math.min(100, Math.round(100 * (1 - (cpu.idle - priorCpu.idle) / (cpu.total - priorCpu.total)))),
        )
      : null;
  priorCpu = cpu;
  const page = Number(vm.match(/page size of (\d+)/)?.[1]);
  const pages = ["free", "inactive", "speculative"].map((k) =>
    Number(vm.match(new RegExp("Pages " + k + ":\\s+(\\d+)"))?.[1]),
  );
  const bytes = page * pages.reduce((x, y) => x + y, 0);
  available = Number.isFinite(bytes) ? Math.min(bytes, totalmem()) : null;
  delta = current?.swap != null && next.swap != null && consecutive ? next.swap - current.swap : null;
  highCpu = (percent ?? 0) > 90 ? highCpu + 1 : 0;
  const ratio = available === null ? 1 : available / totalmem();
  ({ level, limit, calm } = pressureBudget(next, ratio, delta, highCpu, limit, calm));
  current = next;
  sampled = now;
  for (const [id, v] of labels) if (now - v.at > 75000) labels.delete(id);
  for (const [id, v] of diskWaits) if (now - v.at > 75000) diskWaits.delete(id);
  for (const [id, v] of deferred) if (now - v > 75000) deferred.delete(id);
}
export async function sampleMac(force = false) {
  if (!macResources) return;
  if (pending) return pending;
  const now = sampleTime();
  if (now >= attempted && now - attempted < (force ? 3000 : 9000)) return;
  attempted = now;
  pending = (async () => {
    const [{ stdout }, vm] = await Promise.all([
      execute(helper, [], { timeout: 3500 }),
      execute("/usr/bin/vm_stat", [], { timeout: 1800 }).then(
        (x) => x.stdout,
        () => "",
      ),
    ]);
    const reading: Reading = JSON.parse(stdout);
    if (Array.isArray(reading.volumes)) update(reading, vm);
  })()
    .catch(() => {})
    .finally(() => {
      pending = undefined;
    });
  return pending;
}
const fresh = () => {
  const age = sampleTime() - sampled;
  return sampled > 0 && age >= 0 && age < 45000;
};
export function setForeground(value: boolean) {
  interactive = value;
}
export function agentLimit(max: number) {
  // 4 is the top step of pressureBudget: the Mac has room, so only the limit of the caller applies.
  return macResources && fresh() && limit < 4 ? Math.min(max, limit) : max;
}
export function capacityHold(key: string, used: number, max: number, background: boolean) {
  if (!macResources) return null;
  const allowed = agentLimit(max);
  const ceiling = background && interactive && allowed > 1 && allowed < max ? allowed - 1 : allowed;
  if (used < ceiling || ceiling >= max) {
    labels.delete(key);
    return null;
  }
  const reason =
    ceiling === 0
      ? "Critical resource pressure"
      : ceiling < allowed
        ? "Capacity reserved for interactive work"
        : "Reduced Mac capacity";
  labels.set(key, { reason, at: sampleTime() });
  return reason + ". New work can start when capacity returns.";
}
const optional = new Set([
  "improver-review",
  "pr-cache",
  "pr-sync",
  "pr-watch",
  "pr-links",
  "db-compact",
  "db-reclaim",
  "storage-cleanup",
  "outbox-pruning",
  "memory-index",
]);
export function deferWorker(id: string) {
  if (!macResources || !optional.has(id)) return false;
  const now = sampleTime();
  const isHeavy = ["improver-review", "db-compact", "db-reclaim", "storage-cleanup", "memory-index"].includes(
    id,
  );
  const start = delays.get(id) ?? now;
  if (
    fresh() &&
    (limit === 0 || ((limit < 3 || (isHeavy && (interactive || limit < 4))) && now - start < 15 * 60000))
  ) {
    delays.set(id, start);
    deferred.set(id, now);
    return true;
  }
  deferred.delete(id);
  delays.delete(id);
  return false;
}

const pins = new Map<string, string>();
const store = join(home, "workspace-volumes-v1.json");
let readable = true;
if (macResources) {
  try {
    const saved: unknown = JSON.parse(readFileSync(store, "utf8"));
    if (!Array.isArray(saved)) throw Error();
    for (const pair of saved) {
      if (
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        typeof pair[0] !== "string" ||
        typeof pair[1] !== "string"
      )
        throw Error();
      pins.set(pair[0], pair[1]);
    }
  } catch (e) {
    readable = (e as NodeJS.ErrnoException).code === "ENOENT";
  }
}
function bind(key: string, uuid: string) {
  if (!readable) return false;
  if (pins.has(key)) return pins.get(key) === uuid;
  const tmp = store + "." + randomUUID();
  try {
    writeFileSync(tmp, JSON.stringify([...pins, [key, uuid]]), { mode: 0o600, flag: "wx" });
    renameSync(tmp, store);
    pins.set(key, uuid);
    return true;
  } catch {
    return false;
  }
}
export function volumeRisk(
  disk: Volume | undefined,
  verified: boolean,
  expected: readonly (string | undefined)[],
  write: boolean,
): string | null {
  if (!verified || !disk?.uuid) return "cannot verify the original volume";
  if (expected.some((uuid) => uuid !== undefined && uuid !== disk.uuid))
    return "different volume, reconnect the original";
  if (write && disk.readOnly) return "read-only volume";
  if (write && disk.free != null && disk.free < 512 * 1024 * 1024) return "less than 512 MiB available";
  return null;
}

const volumeRoot = (path: string) => path.match(/^\/Volumes\/[^/]+/)?.[0];
const hash = (key: string) => createHash("sha256").update(key).digest("hex");
export async function workspaceHold(folder: string, write = true): Promise<string | null> {
  if (!macResources || !folder || !folder.startsWith("/")) return null;
  const path = resolve(folder);
  const key = hash(path);
  const physical = await realpath(path).catch(() => null);
  const mount = volumeRoot(physical ?? path) ?? volumeRoot(path);
  const hold = (reason: string) => {
    diskWaits.set(key, { reason, at: sampleTime() });
    return reason;
  };
  if (!mount) {
    if (pins.has(key)) return hold("Original external workspace is unavailable");
    if (!readable && !physical) return hold("Workspace volume history is unreadable");
    diskWaits.delete(key);
    return null;
  }
  const title = mount.slice(9);
  if (!physical) return hold(title + " · reconnect the drive or restore access to the project folder");
  await sampleMac(true);
  const disk = current?.volumes.find((v) => v.root === mount);
  const rootKey = hash(mount);
  const reason = volumeRisk(disk, fresh() && readable, [pins.get(rootKey), pins.get(key)], write);
  if (reason || !disk?.uuid) return hold(title + " · " + (reason ?? "cannot verify the original volume"));
  try {
    const attrs = await stat(physical);
    if (!attrs.isDirectory() || attrs.dev >>> 0 !== disk.device >>> 0 || (await realpath(path)) !== physical)
      return hold(title + " · workspace mount changed");
    await access(physical, constants.R_OK | constants.X_OK | (write ? constants.W_OK : 0));
  } catch {
    return hold(title + " · workspace access unavailable");
  }
  if (!bind(rootKey, disk.uuid) || !bind(key, disk.uuid))
    return hold(title + " · cannot protect the workspace identity");
  diskWaits.delete(key);
  return null;
}
export function macSnapshot() {
  const now = sampleTime();
  const recent = (items: typeof labels) => Array.from(items.values()).filter((x) => now - x.at < 75000);
  return {
    sampled,
    stale: !fresh(),
    level,
    limit: agentLimit(4),
    interactive,
    percent,
    available,
    total: totalmem(),
    swap: current?.swap ?? null,
    delta,
    thermal: current?.thermal ?? "unknown",
    lowPower: current?.lowPower ?? false,
    volumes: (current?.volumes ?? []).map(({ root, free, total, readOnly, uuid }) => ({
      root,
      free,
      total,
      readOnly,
      changed: pins.has(hash(root)) && pins.get(hash(root)) !== uuid,
    })),
    diskHolds: recent(diskWaits).length,
    waiting: recent(labels).length,
    holds: [...new Set([...recent(labels), ...recent(diskWaits)].map((x) => x.reason))],
    deferred: [...deferred].filter(([, at]) => now - at < 75000).map(([id]) => id),
  };
}
