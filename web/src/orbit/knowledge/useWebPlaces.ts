// Finds the places of the memory web away from the page, so that the page stays quick.
import { useEffect, useRef, type RefObject } from "react";

import { shortName } from "./drawWeb";
import { DEFAULT_SPACING, type Spacing } from "./mapForces";
import type { MemoryWebData } from "./webModel";
import { layoutWeb, type WebShape } from "./webLayout";
import type { WebPlaces, WebTask } from "./webLayout.worker";

/** A smaller web needs no worker. */
const SMALL_WEB = 500;

interface KnownWeb {
  readonly key: string;
  readonly aspect: number;
  readonly ids: ReadonlyArray<string>;
  readonly places: Float32Array;
}
/** The last finished web. Memory opens again with the same places. */
let last: KnownWeb | null = null;

/** The places of the last web for the dots that are still here. A new dot has NaN. */
export function knownPlaces(from: Pick<KnownWeb, "ids" | "places"> | null, ids: ReadonlyArray<string>): Float32Array | null {
  if (!from) return null;
  const at = new Map(from.ids.map((id, i) => [id, i]));
  const known = new Float32Array(2 * ids.length).fill(NaN);
  ids.forEach((id, i) => {
    const old = at.get(id);
    if (old === undefined) return;
    known[2 * i] = from.places[2 * old]!;
    known[2 * i + 1] = from.places[2 * old + 1]!;
  });
  return known;
}

export interface WebMotion {
  /** The places that the page shows now, and the places that they move to. */
  shown: Float32Array;
  goal: Float32Array;
  /** Changes with each new goal. */
  version: number;
  isDone: boolean;
}

export function useWebPlaces(web: MemoryWebData, spacing: Spacing, still: boolean, onChange: () => void, measure: () => number): RefObject<WebMotion> {
  const motion = useRef<WebMotion>({ shown: new Float32Array(), goal: new Float32Array(), version: 0, isDone: false });
  /** The shape of the window when Memory opens. An open note or a hidden list does not move the dots. */
  const shape = useRef(0);
  useEffect(() => {
    const aspect = shape.current || Math.min(1.6, Math.max(0.6, Math.round(measure() * 2.5) / 2.5));
    shape.current = aspect;
    const key = `${web.key}:${spacing.repel}:${spacing.distance}:${spacing.pull}:${aspect}`;
    const known = knownPlaces(last?.aspect === aspect ? last : null, web.ids);
    const take = (places: Float32Array, isDone: boolean) => {
      const now = motion.current;
      const jumps = still || now.shown.length !== places.length;
      motion.current = { shown: jumps ? places.slice() : now.shown, goal: places, version: now.version + 1, isDone };
      if (isDone) last = { key, aspect, ids: web.ids, places };
      onChange();
    };
    if (last?.key === key && known) {
      motion.current = { ...motion.current, shown: known.slice() };
      take(known, true);
      return;
    }
    // Dots that already show start at their place. The order of the dots can change.
    motion.current = { ...motion.current, shown: known && !known.some(Number.isNaN) ? known.slice() : new Float32Array() };
    const input: WebShape = {
      notes: web.notes,
      holder: web.holder,
      home: web.home,
      group: web.group,
      from: web.from,
      to: web.to,
      letters: Uint8Array.from(web.stars, ({ name }) => shortName(name).length),
    };
    const forces = {
      push: spacing.repel / DEFAULT_SPACING.repel,
      length: spacing.distance / DEFAULT_SPACING.distance,
      pull: spacing.pull / DEFAULT_SPACING.pull,
      aspect,
    };
    const here = () => {
      const places = [...layoutWeb(input, forces, known)].at(-1);
      if (places) take(places, true);
    };
    if (web.ids.length <= SMALL_WEB || typeof Worker === "undefined") {
      here();
      return;
    }
    const worker = new Worker(new URL("./webLayout.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<WebPlaces>) => {
      if (!still || data.isDone) take(data.places, data.isDone);
      if (data.isDone) worker.terminate();
    };
    worker.onerror = () => {
      worker.terminate();
      here();
    };
    worker.postMessage({ shape: input, forces, known } satisfies WebTask);
    return () => worker.terminate();
  }, [web, spacing, still, onChange, measure]);
  return motion;
}
