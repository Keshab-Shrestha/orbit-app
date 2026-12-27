import type { RoomMessage } from "../helpers/goalRoomModel";

export type Cursor = { at: number; keys: readonly string[] };

export function cursorFor(messages: readonly RoomMessage[]): Cursor | null {
  const last = messages.at(-1);
  if (!last) return null;
  return { at: last.at, keys: messages.filter(m => m.at === last.at).map(m => m.key) };
}

export function unread(messages: readonly RoomMessage[], cursor: Cursor | null) {
  if (!cursor) return messages;
  return messages.filter(m => m.at > cursor.at || (m.at === cursor.at && !cursor.keys.includes(m.key)));
}

export function readCursor(key: string): Cursor | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    return Number.isFinite(value?.at) && Array.isArray(value.keys) ? value : null;
  } catch {
    return null;
  }
}

export type BriefingSchedule = {
  daily: string | null;
  paused: boolean;
  remindAt: number | null;
  delivered: string | null;
};

export const noSchedule: BriefingSchedule = { daily: null, paused: false, remindAt: null, delivered: null };

export function clockTime(value: string) {
  const time = value.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)[.!?]?$/);
  return time ? time[1]!.padStart(2, "0") + ":" + time[2] : null;
}

export function readSchedule(key: string): BriefingSchedule {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "null");
    return {
      daily: typeof data?.daily === "string" ? clockTime(data.daily) : null,
      paused: data?.paused === true,
      remindAt: Number.isFinite(data?.remindAt) ? data.remindAt : null,
      delivered: typeof data?.delivered === "string" ? data.delivered : null,
    };
  } catch {
    return noSchedule;
  }
}

// Device-local calendar days follow timezone changes. A missed day never produces a burst.
export function dueBriefing(schedule: BriefingSchedule, now: Date, quiet: boolean) {
  if (quiet || schedule.paused) return null;
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(v => String(v).padStart(2, "0")).join("-");
  const time = [now.getHours(), now.getMinutes()].map(v => String(v).padStart(2, "0")).join(":");
  const dailyDue = schedule.daily && time >= schedule.daily && (!schedule.delivered || date > schedule.delivered);
  const reminderDue = schedule.remindAt !== null && now.getTime() >= schedule.remindAt;
  if (!dailyDue && !reminderDue) return null;
  return { ...schedule, delivered: dailyDue ? date : schedule.delivered, remindAt: reminderDue ? null : schedule.remindAt };
}

// Multiple windows may have different projections of the same conversation.
// Never rewind an existing cursor or discard seen IDs at the same millisecond.
export function mergeCursor(saved: Cursor | null, incoming: Cursor): Cursor {
  if (!saved || saved.at < incoming.at) return incoming;
  if (saved.at > incoming.at) return saved;
  return { at: saved.at, keys: [...new Set([...saved.keys, ...incoming.keys])] };
}
