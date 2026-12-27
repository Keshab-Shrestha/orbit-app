// Small date helpers for the knowledge pages. Local time, no library.
const DAY_MS = 86_400_000;

const pad = (value: number) => String(value).padStart(2, "0");

/** The local day of a time, as "2026-11-13". */
export function dayKey(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export interface DayGroup<T> {
  readonly key: string;
  readonly items: ReadonlyArray<T>;
}

/** Groups rows by local day. Newest day first, newest row first inside a day. */
export function groupByDay<T extends { readonly createdAt: string }>(
  rows: ReadonlyArray<T>,
  oldest=false,
): ReadonlyArray<DayGroup<T>> {
  const sorted = [...rows].sort((a, b) => (Date.parse(b.createdAt) - Date.parse(a.createdAt)) * (oldest?-1:1));
  const groups: Array<{ key: string; items: T[] }> = [];
  for (const row of sorted) {
    const key = dayKey(row.createdAt);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(row);
    else groups.push({ key, items: [row] });
  }
  return groups;
}

/** "Today", "Yesterday" or "Fri 7 Nov". */
export function dayLabel(key: string, now: Date): string {
  if (key === dayKey(now.toISOString())) return "Today";
  if (key === dayKey(new Date(now.getTime() - DAY_MS).toISOString())) return "Yesterday";
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function timeAgo(iso: string, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}
