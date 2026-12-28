import * as DateTime from "effect/DateTime";
// Schedule picker logic. The stored value stays ONE string (WorkflowTrigger.every).
// New values are written as plain words ("Every Mon, Wed at 08:00") or as a 5-field cron
// string. Old free text still loads: `parseSchedule` reads what it can and keeps the rest
// as `advanced` text, shown as-is.

export type Freq = "minutes" | "hours" | "daily" | "weekdays" | "weekly" | "monthly" | "once";

export interface ScheduleState {
  readonly freq: Freq;
  /** N for "Every N minutes/hours". */
  readonly every: number;
  /** "HH:MM", 24 hours. */
  readonly time: string;
  /** Weekly: 0 = Sunday ... 6 = Saturday. */
  readonly days: ReadonlyArray<number>;
  readonly dayOfMonth: number;
  /** Once: "YYYY-MM-DD" or "". */
  readonly date: string;
  /** IANA zone. */
  readonly tz: string;
  /** When not null the owner (or an old value) uses this text as-is. A cron string or free text. */
  readonly advanced: string | null;
}

export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const FULL_DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export const systemTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export const defaultSchedule = (tz: string = systemTimeZone()): ScheduleState => ({
  freq: "daily",
  every: 1,
  time: "08:00",
  days: [1],
  dayOfMonth: 1,
  date: "",
  tz,
  advanced: null,
});

const pad = (n: number): string => String(n).padStart(2, "0");
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, Math.round(n) || lo));

// ---- serialise ----------------------------------------------------------

/** The stored string. "" means the picker is not complete (Once without a date). */
export function serializeSchedule(s: ScheduleState, systemTz: string = systemTimeZone()): string {
  if (s.advanced !== null) return s.advanced.trim();
  const zone = s.tz !== systemTz ? ` (${s.tz})` : "";
  const at = ` at ${s.time}`;
  switch (s.freq) {
    case "minutes":
      return `Every ${clamp(s.every, 1, 59)} minute${s.every === 1 ? "" : "s"}${zone}`;
    case "hours":
      return `Every ${clamp(s.every, 1, 23)} hour${s.every === 1 ? "" : "s"}${zone}`;
    case "daily":
      return `Every day${at}${zone}`;
    case "weekdays":
      return `Every weekday${at}${zone}`;
    case "weekly": {
      const days = [...new Set(s.days)].sort((a, b) => a - b).map((d) => DAY_NAMES[d]);
      return days.length === 0 ? "" : `Every ${days.join(", ")}${at}${zone}`;
    }
    case "monthly":
      return `Every month on day ${clamp(s.dayOfMonth, 1, 31)}${at}${zone}`;
    case "once":
      return s.date === "" ? "" : `Once on ${s.date}${at}${zone}`;
  }
}

// ---- parse --------------------------------------------------------------

const TIME = String.raw`(\d{1,2})(?::(\d{2}))?\s*(am|pm)?`;

function readTime(h: string | undefined, m: string | undefined, ap: string | undefined): string | null {
  let hour = Number(h);
  const minute = m === undefined ? 0 : Number(m);
  if (ap) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (ap.toLowerCase() === "pm" ? 12 : 0);
  }
  return hour > 23 || minute > 59 ? null : `${pad(hour)}:${pad(minute)}`;
}

function readDays(text: string): number[] | null {
  const out: number[] = [];
  for (const word of text.toLowerCase().split(/[,\s]+|\band\b/).filter(Boolean)) {
    const idx = FULL_DAYS.findIndex((d) => d === word || d.slice(0, 3) === word);
    if (idx < 0) return null;
    out.push(idx);
  }
  return out.length > 0 ? out : null;
}

function fromCron(cron: string, base: ScheduleState): ScheduleState | null {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [mi, ho, dom, mon, dow] = f as [string, string, string, string, string];
  const num = /^\d+$/;
  const step = /^\*\/(\d+)$/;
  const hm = (): string | null => (num.test(mi) && num.test(ho) ? readTime(ho, mi, undefined) : null);
  if (mon !== "*") return null;
  if (ho === "*" && dom === "*" && dow === "*" && step.test(mi))
    return { ...base, freq: "minutes", every: Number(step.exec(mi)![1]) };
  if (mi === "0" && dom === "*" && dow === "*" && step.test(ho))
    return { ...base, freq: "hours", every: Number(step.exec(ho)![1]) };
  const time = hm();
  if (time === null) return null;
  if (dom === "*" && dow === "*") return { ...base, freq: "daily", time };
  if (dom === "*" && dow === "1-5") return { ...base, freq: "weekdays", time };
  if (dom === "*" && /^[0-7](,[0-7])*$/.test(dow))
    return { ...base, freq: "weekly", time, days: dow.split(",").map((d) => Number(d) % 7) };
  if (dow === "*" && num.test(dom) && Number(dom) >= 1 && Number(dom) <= 31)
    return { ...base, freq: "monthly", time, dayOfMonth: Number(dom) };
  return null;
}

/** Reads a stored value. Whatever cannot be read is kept as `advanced` text. */
export function parseSchedule(value: string, systemTz: string = systemTimeZone()): ScheduleState {
  const base = defaultSchedule(systemTz);
  const raw = value.trim();
  const keep: ScheduleState = { ...base, advanced: raw === "" ? null : raw };
  if (raw === "") return base;

  const cron = fromCron(raw, base);
  if (cron) return cron;

  const zoneMatch = /\s*\(([A-Za-z_]+(?:\/[A-Za-z_+\-0-9]+)*)\)\s*$/.exec(raw);
  const tz = zoneMatch?.[1] ?? systemTz;
  const text = (zoneMatch ? raw.slice(0, zoneMatch.index) : raw).trim();
  const b = { ...base, tz };
  let m: RegExpExecArray | null;
  const at = (rx: string): RegExpExecArray | null => new RegExp(`^${rx}$`, "i").exec(text);

  if ((m = at(String.raw`every (?:(\d+) )?minutes?`)))
    return Number(m[1] ?? 1) >= 1 && Number(m[1] ?? 1) <= 59 ? { ...b, freq: "minutes", every: Number(m[1] ?? 1) } : keep;
  if ((m = at(String.raw`every (?:(\d+) )?hours?`)))
    return Number(m[1] ?? 1) >= 1 && Number(m[1] ?? 1) <= 23 ? { ...b, freq: "hours", every: Number(m[1] ?? 1) } : keep;
  const timeOf = (mm: RegExpExecArray, i: number): string | null => readTime(mm[i], mm[i + 1], mm[i + 2]);
  if ((m = at(String.raw`(?:every day|daily) at ${TIME}`))) {
    const time = timeOf(m, 1);
    return time ? { ...b, freq: "daily", time } : keep;
  }
  if ((m = at(String.raw`(?:every weekday|weekdays) at ${TIME}`))) {
    const time = timeOf(m, 1);
    return time ? { ...b, freq: "weekdays", time } : keep;
  }
  if ((m = at(String.raw`every month on (?:the )?(?:day )?(\d{1,2})(?:st|nd|rd|th)? at ${TIME}`))) {
    const time = timeOf(m, 2);
    const dom = Number(m[1]);
    return time && dom >= 1 && dom <= 31 ? { ...b, freq: "monthly", dayOfMonth: dom, time } : keep;
  }
  if ((m = at(String.raw`once on (\d{4}-\d{2}-\d{2}) at ${TIME}`))) {
    const time = timeOf(m, 2);
    return time ? { ...b, freq: "once", date: m[1]!, time } : keep;
  }
  if ((m = at(String.raw`every ([a-z, ]+?) at ${TIME}`))) {
    const days = readDays(m[1]!);
    const time = timeOf(m, 2);
    return days && time ? { ...b, freq: "weekly", days, time } : keep;
  }
  return keep;
}

// ---- cron ---------------------------------------------------------------

/** Cron for a picker state. null for "once", or for advanced text. */
export function toCron(s: ScheduleState): string | null {
  if (s.advanced !== null) return s.advanced;
  const [h, mi] = s.time.split(":").map(Number) as [number, number];
  switch (s.freq) {
    case "minutes":
      return `*/${clamp(s.every, 1, 59)} * * * *`;
    case "hours":
      return `0 */${clamp(s.every, 1, 23)} * * *`;
    case "daily":
      return `${mi} ${h} * * *`;
    case "weekdays":
      return `${mi} ${h} * * 1-5`;
    case "weekly":
      return `${mi} ${h} * * ${[...new Set(s.days)].sort((a, b) => a - b).join(",") || "*"}`;
    case "monthly":
      return `${mi} ${h} ${clamp(s.dayOfMonth, 1, 31)} * *`;
    case "once":
      return null;
  }
}

function field(text: string, lo: number, hi: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of text.split(",")) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[2] === undefined ? 1 : Number(m[2]);
    if (step < 1) return null;
    let a = lo;
    let b = hi;
    if (m[1] !== "*") {
      const [x, y] = m[1]!.split("-");
      a = Number(x);
      b = y === undefined ? (m[2] === undefined ? a : hi) : Number(y);
    }
    if (a < lo || b > hi || a > b) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}

export interface CronSets {
  readonly min: Set<number>;
  readonly hour: Set<number>;
  readonly dom: Set<number>;
  readonly mon: Set<number>;
  readonly dow: Set<number>;
  readonly domAny: boolean;
  readonly dowAny: boolean;
}

/** null when `cron` is not a valid 5-field cron string. */
export function parseCron(cron: string): CronSets | null {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [a, b, c, d, e] = f as [string, string, string, string, string];
  const min = field(a, 0, 59);
  const hour = field(b, 0, 23);
  const dom = field(c, 1, 31);
  const mon = field(d, 1, 12);
  const dowRaw = field(e, 0, 7);
  if (!min || !hour || !dom || !mon || !dowRaw) return null;
  const dow = new Set([...dowRaw].map((v) => v % 7));
  return { min, hour, dom, mon, dow, domAny: c === "*", dowAny: e === "*" };
}

export const looksLikeCron = (text: string): boolean => text.trim().split(/\s+/).length === 5 && /^[\d*/,\-\s]+$/.test(text.trim());

// ---- next run -----------------------------------------------------------

// ponytail: the zone offset is read once at `now`; a DST change before the next run shifts it by 1 h.
function offsetMs(now: Date, tz: string): number {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    }).formatToParts(now);
    const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
    const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
    return wall - Math.floor(now.getTime() / 1000) * 1000;
  } catch {
    return -now.getTimezoneOffset() * 60_000;
  }
}

const SEARCH_DAYS = 400;

/** The next run after `now`, or null (past "once", invalid cron, advanced free text). */
export function nextRun(s: ScheduleState, now: Date = DateTime.toDateUtc(DateTime.nowUnsafe())): Date | null {
  const off = offsetMs(now, s.tz);
  if (s.advanced === null && s.freq === "once") {
    if (s.date === "") return null;
    const [y, mo, d] = s.date.split("-").map(Number) as [number, number, number];
    const [h, mi] = s.time.split(":").map(Number) as [number, number];
    const at = DateTime.toDateUtc(DateTime.makeUnsafe(Date.UTC(y, mo - 1, d, h, mi) - off));
    return at.getTime() > now.getTime() ? at : null;
  }
  const cron = toCron(s);
  const sets = cron === null ? null : parseCron(cron);
  if (!sets) return null;
  // Work in "wall clock as UTC" time, one minute at a time (at most ~576k steps).
  const start = Math.floor((now.getTime() + off) / 60_000) * 60_000 + 60_000;
  const end = start + SEARCH_DAYS * 86_400_000;
  for (let t = start; t < end; t += 60_000) {
    const w = DateTime.toDateUtc(DateTime.makeUnsafe(t));
    if (!sets.mon.has(w.getUTCMonth() + 1)) {
      t = Date.UTC(w.getUTCFullYear(), w.getUTCMonth() + 1, 1) - 60_000;
      continue;
    }
    const dayOk =
      sets.domAny || sets.dowAny
        ? sets.dom.has(w.getUTCDate()) && sets.dow.has(w.getUTCDay())
        : sets.dom.has(w.getUTCDate()) || sets.dow.has(w.getUTCDay());
    if (!dayOk) {
      t = Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate() + 1) - 60_000;
      continue;
    }
    if (sets.hour.has(w.getUTCHours()) && sets.min.has(w.getUTCMinutes())) return DateTime.toDateUtc(DateTime.makeUnsafe(t - off));
  }
  return null;
}

/** "Mon, Nov 17, 08:00" in the schedule zone. */
export function formatNextRun(at: Date, tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(at);
  } catch {
    return at.toISOString();
  }
}

export interface Preview {
  /** Plain words of the schedule. */
  readonly text: string;
  /** "Mon, Nov 17, 08:00 (Asia/Tokyo)" or null. */
  readonly next: string | null;
  /** Set when advanced text looks like cron but is not valid. */
  readonly error: string | null;
}

export function previewSchedule(s: ScheduleState, now: Date = DateTime.toDateUtc(DateTime.nowUnsafe()), systemTz: string = systemTimeZone()): Preview {
  const text = serializeSchedule(s, systemTz);
  if (s.advanced !== null && looksLikeCron(s.advanced) && parseCron(s.advanced) === null)
    return { text, next: null, error: "This is not a valid cron expression." };
  const at = nextRun(s, now);
  return { text, next: at ? `${formatNextRun(at, s.tz)} (${s.tz})` : null, error: null };
}
