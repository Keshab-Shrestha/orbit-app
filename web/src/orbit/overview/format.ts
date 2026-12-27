// Number, size and time text for the overview pages. Pure, with the clock passed in.

export function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}K`;
  return String(Math.round(value));
}

export function formatUsd(value: number): string {
  return `$${value.toFixed(2)}`;
}

export function formatPercent(share: number): string {
  return `${Math.round(share * 100)}%`;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-11-13" to "Fri 13". Fixed English names, in UTC, so output never depends on the machine. */
export function formatDayShort(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  return `${WEEKDAYS[date.getUTCDay()] ?? ""} ${date.getUTCDate()}`;
}

/** "13 Nov, 22:00" in UTC. */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()] ?? ""}, ${hh}:${mm}`;
}

export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()] ?? ""}`;
}

/** "5 min ago", "3 h ago", "2 d ago". Null gives "never"; future or under a minute gives "just now". */
export function formatAgo(iso: string | null, now: Date): string {
  if (!iso) return "never";
  const ms = now.getTime() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 60_000) return "just now";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

/** Last path part, or the whole text if it has no slash. */
export function lastSegment(path: string): string {
  const parts = path.split("/").filter((part) => part !== "");
  return parts[parts.length - 1] ?? path;
}

export interface ProjectInput {
  readonly name: string;
  readonly path: string;
  readonly remoteUrl: string | null;
}

/** A project name and folder from a path or a clone URL. Returns null for blank input. */
export function projectFromInput(input: string): ProjectInput | null {
  const text = input.trim();
  if (text === "") return null;
  const isUrl = /^(https?:\/\/|git@|ssh:\/\/)/.test(text);
  const name = lastSegment(text.replace(/\.git$/, "").replace(/:/g, "/")) || "project";
  return isUrl
    ? { name, path: `~/Developer/${name}`, remoteUrl: text }
    : { name, path: text, remoteUrl: null };
}
