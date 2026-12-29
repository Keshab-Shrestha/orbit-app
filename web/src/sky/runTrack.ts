/** One finished piece of work. `start` is null when only the finish time is known. */
export type Mark = {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly state: "done" | "failed" | "stopped";
  readonly start: number | null;
  readonly end: number;
  readonly open: () => void;
};
export type PlacedMark = Mark & { readonly left: number; readonly width: number; readonly level: number };

const HOUR = 3_600_000;
/** Marks closer than this part of the track go on another level, so each one can be hovered. */
const GAP = 0.014;

/** Places marks between two times (0 to 1). Marks that would touch go on the next free level. */
export function placeMarks(marks: ReadonlyArray<Mark>, from: number, to: number): PlacedMark[] {
  const at = (time: number) => Math.min(1, Math.max(0, (time - from) / (to - from)));
  const taken: number[] = [];
  return marks
    .filter((mark) => mark.end >= from && mark.end <= to)
    .map((mark) => {
      const left = at(mark.start === null ? mark.end : Math.min(mark.start, mark.end));
      return { ...mark, left, width: at(mark.end) - left, level: 0 };
    })
    .toSorted((a, b) => a.left - b.left || a.end - b.end)
    .map((mark) => {
      const free = taken.findIndex((end) => end + GAP <= mark.left);
      const level = free < 0 ? taken.length : free;
      taken[level] = mark.left + mark.width;
      return { ...mark, level };
    });
}

/** Full local hours between two times, `step` hours apart. */
export function hourTicks(from: number, to: number, step: number): number[] {
  const first = new Date(from);
  first.setMinutes(0, 0, 0);
  first.setHours(Math.ceil(first.getHours() / step) * step);
  const ticks: number[] = [];
  for (let time = first.getTime(); time < to; time += step * HOUR) if (time > from) ticks.push(time);
  return ticks;
}

export type Day = { readonly from: number; readonly to: number; readonly marks: ReadonlyArray<PlacedMark> };

/** The local days that have finished work, newest first. */
export function byDay(marks: ReadonlyArray<Mark>): Day[] {
  const days = new Map<number, Mark[]>();
  for (const mark of marks) {
    const day = new Date(mark.end).setHours(0, 0, 0, 0);
    days.set(day, [...(days.get(day) ?? []), mark]);
  }
  return [...days]
    .toSorted(([a], [b]) => b - a)
    .map(([from, own]) => {
      const next = new Date(from);
      const to = next.setDate(next.getDate() + 1);
      return { from, to, marks: placeMarks(own, from, to) };
    });
}
