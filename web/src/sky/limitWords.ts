const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const some = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** The time until a reset in full words, for example "3 days and 16 hours". */
export function waitInWords(ms: number): string {
  const days = Math.floor(ms / DAY);
  const hours = Math.floor((ms % DAY) / HOUR);
  const minutes = Math.max(1, Math.floor((ms % HOUR) / 60_000));
  if (days > 0) return hours > 0 ? `${some(days, "day")} and ${some(hours, "hour")}` : some(days, "day");
  if (hours > 0) return `${some(hours, "hour")} and ${some(minutes, "minute")}`;
  return some(minutes, "minute");
}

/** "today", "tomorrow", a weekday in the next six days, then the date. */
export function dayInWords(at: number, now: number): string {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - midnight) / DAY);
  if (days <= 0) return "today";
  if (days === 1) return "tomorrow";
  return new Date(at).toLocaleDateString("en", days < 7 ? { weekday: "long" } : { month: "long", day: "numeric" });
}
