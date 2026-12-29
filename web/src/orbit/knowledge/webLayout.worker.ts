import { layoutWeb, type WebForces, type WebShape } from "./webLayout";

export interface WebTask {
  readonly shape: WebShape;
  readonly forces: WebForces;
  readonly known: Float32Array | null;
}
export interface WebPlaces {
  readonly places: Float32Array;
  readonly isDone: boolean;
}
/** The time between two views of the moving web, in milliseconds. */
const SHOW_EVERY = 60;

self.onmessage = ({ data }: MessageEvent<WebTask>) => {
  let shown = performance.now();
  let last = new Float32Array();
  for (const places of layoutWeb(data.shape, data.forces, data.known)) {
    last = places as Float32Array<ArrayBuffer>;
    if (performance.now() - shown < SHOW_EVERY) continue;
    shown = performance.now();
    self.postMessage({ places, isDone: false } satisfies WebPlaces);
  }
  self.postMessage({ places: last, isDone: true } satisfies WebPlaces);
};
